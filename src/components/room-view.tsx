"use client";

import React, { useEffect, useState, useRef, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import {
  Room,
  RoomEvent,
  Participant,
  RemoteParticipant,
  LocalAudioTrack,
  VideoPresets,
  AudioCaptureOptions,
  Track,
} from "livekit-client";
import { ParticipantGrid } from "@/components/media/participant-grid";
import { RoomControlBar } from "@/components/room-control-bar";
import { ChatPanel } from "@/components/chat/chat-panel";
import { InviteModal } from "@/components/invite-modal";
import { HostControlsDialog } from "@/components/host/host-controls-dialog";
import { FloatingReactions } from "@/components/social/floating-reactions";
import { BrandLogo, BrandMark } from "@/components/brand-logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { RoomSidebarLeft } from "@/components/room/room-sidebar-left";
import { MediaQueuePanel } from "@/components/room/media-queue-panel";
import { MediaStage } from "@/components/room/media-stage";
import { AddMediaDialog } from "@/components/room/add-media-dialog";
import { useRoomDataChannel } from "@/hooks/use-room-data-channel";
import { useMediaQueue } from "@/hooks/use-media-queue";
import { useAudioPlayback } from "@/hooks/use-audio-playback";
import { useNoiseFilter } from "@/hooks/use-noise-filter";
import { effectiveKrispRequested, micCaptureProcessing } from "@/lib/krisp";
import { useFullscreen } from "@/hooks/use-fullscreen";
import { useDeviceList } from "@/hooks/use-device-list";
import { readDevicePrefs, writeDevicePrefs } from "@/hooks/use-device-prefs";
import { ScreenChatOverlay } from "@/components/chat/screen-chat-overlay";
import { ScreenChatOverlaySettings } from "@/components/chat/screen-chat-overlay-settings";
import {
  ClientSession,
  HostCommandPacket,
  OverlayChatConfig,
  PublicParticipant,
  ScreenShareQualityMode,
} from "@/types";
import { boostShareAudioSender, describeShareAudio, isFirefoxBrowser, isScreenShareSupported, loadShareQualityMode, publishScreenPlaybackAudio, saveShareQualityMode, shareAudioQuality, startScreenShareDirect, type ShareAudioSettings } from "@/lib/media-constraints";
import { capturePlaybackAudio, isMonitoredSpeaker, isPlaybackAudioInput } from "@/lib/share-audio-input";
import { isMovieParticipant } from "@/lib/movie-stream";
import { MovieStreamDialog } from "@/components/room/movie-stream-dialog";
import { useNetworkTelemetry } from "@/hooks/use-network-telemetry";
import { inboundAudioCounters, inboundAudioSignalDb, type InboundAudioCounters } from "@/lib/network-stats";
import { useMicrophoneMonitor } from "@/hooks/use-microphone-monitor";
import {
  createRoomConnectionAttempt,
  classifyDisconnectReason,
  describeDisconnectReason,
} from "@/lib/room-connection-lifecycle";
import { clearRoomSession, saveRoomSession } from "@/lib/session-storage";
import { soundManager } from "@/lib/sound-effects";
import { fetchWithTimeout, isFetchTimeoutError, POLL_TIMEOUT_MS, REQUEST_TIMEOUT_MESSAGE } from "@/lib/fetch-with-timeout";
import { selectIncomingMessages } from "@/lib/chat-notifications";
import { isDuckingSpeaker, shouldShowBrowserNotification, truncateNotificationBody } from "@/lib/viewing-options";
import { RoomNotificationToast, RoomNotification } from "@/components/room/room-notification-toast";
import { capRoomNotifications, getRoomNotificationExpiry } from "@/lib/room-notifications";
import { removeRoomToast, upsertRoomToast, type RoomToast } from "@/lib/room-toasts";
import {
  Loader2,
  AlertTriangle,
  Users,
  X,
  Volume2,
  RefreshCw,
  ListVideo,
  Crown,
  Lock,
  KeyRound,
  Link2,
  Wifi,
  Settings2,
  MoreHorizontal,
  UserPlus,
  CheckCircle2,
} from "lucide-react";

interface RoomViewProps {
  roomCode: string;
  initialSession: ClientSession;
  livekitToken: string;
  livekitUrl: string;
  initialMedia?: { cameraEnabled: boolean; micEnabled: boolean };
  roomCreatedAt?: string;
}

type ExitKind = "kicked" | "ended" | "duplicate";

const OVERLAY_CONFIG_KEY = "addaroom-overlay-config";
const DEFAULT_OVERLAY_CONFIG: OverlayChatConfig = {
  enabled: true,
  opacity: 0.85,
  position: "mid-right",
  fadeOutSeconds: 8,
  hideOwnMessages: false,
  rightSideMigrated: true,
  midRightMigrated: true,
};

function loadOverlayConfig(): OverlayChatConfig {
  if (typeof window === "undefined") return DEFAULT_OVERLAY_CONFIG;
  try {
    const raw = localStorage.getItem(OVERLAY_CONFIG_KEY);
    if (!raw) return DEFAULT_OVERLAY_CONFIG;
    const parsed = JSON.parse(raw) as Partial<OverlayChatConfig>;
    return {
      enabled: parsed.enabled !== false,
      opacity:
        typeof parsed.opacity === "number"
          ? Math.min(1, Math.max(0.2, parsed.opacity))
          : DEFAULT_OVERLAY_CONFIG.opacity,
      // One-time move to mid-right: configs saved before it became the
      // position switch once; enabled/opacity/fade choices preserved.
      position:
        parsed.midRightMigrated !== true
          ? "mid-right"
          : ["mid-right", "bottom-left", "bottom-right", "top-left", "top-right"].includes(
                parsed.position as string,
              )
            ? (parsed.position as OverlayChatConfig["position"])
            : DEFAULT_OVERLAY_CONFIG.position,
      fadeOutSeconds:
        typeof parsed.fadeOutSeconds === "number"
          ? Math.min(15, Math.max(3, parsed.fadeOutSeconds))
          : DEFAULT_OVERLAY_CONFIG.fadeOutSeconds,
      hideOwnMessages: parsed.hideOwnMessages === true,
      rightSideMigrated: true,
      midRightMigrated: true,
    };
  } catch {
    return DEFAULT_OVERLAY_CONFIG;
  }
}

function parseParticipantMetadata(participant?: Participant | null): {
  avatar?: string;
  isHost?: boolean;
} {
  try {
    const parsed = JSON.parse(participant?.metadata || "{}") as Record<string, unknown>;
    return {
      avatar: typeof parsed.avatar === "string" ? parsed.avatar : undefined,
      isHost: parsed.isHost === true,
    };
  } catch {
    return {};
  }
}

/** Stops every local track so mic/camera/screen lights go off immediately. */
function stopLocalTracks(room: Room | null) {
  if (!room) return;
  try {
    room.localParticipant.trackPublications.forEach((publication) => {
      try {
        publication.track?.stop();
      } catch {}
    });
  } catch {}
}

/**
 * Owns the mic-level monitor state so level updates re-render only the
 * control bar subtree, never the whole RoomView tree.
 */
function RoomControlBarWithMicLevel({
  track,
  ...props
}: { track?: LocalAudioTrack | null } & Omit<
  React.ComponentProps<typeof RoomControlBar>,
  "micLevel" | "microphoneDevices"
>) {
  const { level, devices } = useMicrophoneMonitor(track);
  return <RoomControlBar {...props} micLevel={level} microphoneDevices={devices} />;
}

/** Isolated 1s timer for the host dialog quota display. */
function HostControlsDialogWithTimer({
  roomCreatedAtMs,
  ...props
}: { roomCreatedAtMs: number } & Omit<
  React.ComponentProps<typeof HostControlsDialog>,
  "sessionDurationSeconds"
>) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!props.isOpen) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [props.isOpen]);
  const sessionDurationSeconds = Math.max(0, Math.floor((now - roomCreatedAtMs) / 1000));
  return <HostControlsDialog {...props} sessionDurationSeconds={sessionDurationSeconds} />;
}

/** Isolated free-tier usage banner; ticks without re-rendering RoomView. */
function UsageWarningBanner({
  roomCreatedAtMs,
  participantCount,
}: {
  roomCreatedAtMs: number;
  participantCount: number;
}) {
  const [now, setNow] = useState(() => Date.now());
  // Shown once per 90-minute threshold: appears, stays 5s, fades out on
  // its own (or via the x), and does not return until the next threshold.
  const [shownThreshold, setShownThreshold] = useState(0);
  const [phase, setPhase] = useState<"hidden" | "visible" | "fading">("hidden");
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => () => { timersRef.current.forEach(clearTimeout); }, []);
  const elapsedSeconds = Math.max(0, Math.floor((now - roomCreatedAtMs) / 1000));
  const threshold = Math.floor(elapsedSeconds / 5400);
  useEffect(() => {
    if (threshold < 1 || threshold <= shownThreshold) return;
    setShownThreshold(threshold);
    setPhase("visible");
    timersRef.current.forEach(clearTimeout);
    timersRef.current = [
      setTimeout(() => setPhase("fading"), 5000),
      setTimeout(() => setPhase("hidden"), 5600),
    ];
  }, [threshold, shownThreshold]);
  const dismiss = () => {
    timersRef.current.forEach(clearTimeout);
    setPhase("fading");
    timersRef.current = [setTimeout(() => setPhase("hidden"), 600)];
  };
  // Visible only during its 5s window (+ fade); hidden between thresholds.
  const fadingOut = phase === "fading";
  if (phase === "hidden" || threshold < 1 || threshold !== shownThreshold) return null;
  const minutes = Math.floor(elapsedSeconds / 60);
  const usedHours = ((elapsedSeconds / 3600) * Math.max(1, participantCount)).toFixed(1);
  return (
    <div className={`flex justify-center px-3 pt-2 z-30 animate-in fade-in slide-in-from-top-2 duration-500 transition-all ${fadingOut ? "pointer-events-none -translate-y-1 opacity-0 duration-500" : "opacity-100"}`} role="alert">
      <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-amber-300/30 bg-gradient-to-r from-amber-500/20 via-amber-400/10 to-cyan-400/10 py-1.5 pl-3 pr-1.5 text-xs font-medium text-amber-50 shadow-[0_4px_24px_rgba(245,158,11,0.18)] backdrop-blur-md">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-400/25 text-[11px]" aria-hidden="true">⏳</span>
        <span className="truncate">
          {minutes} min adda · ~{usedHours} of 100 free hrs used
        </span>
        <button
          onClick={dismiss}
          className="shrink-0 rounded-full p-1 text-amber-200/80 transition-colors hover:bg-amber-400/20 hover:text-white"
          aria-label="Dismiss usage notice"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

function formatStat(value: number | null | undefined, unit: string): string {
  return value === null || value === undefined ? "—" : `${value} ${unit}`;
}

type RoomConnectionStage = "preparing" | "connecting" | "connected" | "reconnecting" | "failed";

/**
 * Browser-level mic constraints: cancellation on, AGC OFF (AGC pumps
 * the noise floor up during silence — "noise comes and goes"), voice
 * isolation on. Krisp-on refinements are applied per enable/unmute.
 */
// Browser NS ON in the defaults: if Krisp never runs (unsupported,
 // failed, SDK-internal restart), the mic still has cancellation.
 // When Krisp does run, applyMicNoiseSuppression turns browser NS off
 // on the live track. (Previously defaults had NS off assuming Krisp.)
const MIC_CAPTURE_OPTIONS: AudioCaptureOptions = micCaptureProcessing(true, false);

export function RoomView({
  roomCode,
  initialSession,
  livekitToken,
  livekitUrl,
  initialMedia,
  roomCreatedAt,
}: RoomViewProps) {
  const encodedRoomCode = encodeURIComponent(roomCode);
  const router = useRouter();
  const [session, setSession] = useState<ClientSession>(initialSession);
  const [room, setRoom] = useState<Room | null>(null);
  const [connected, setConnected] = useState(false);
  const [connectingError, setConnectingError] = useState<string | null>(null);
  const [connectionStage, setConnectionStage] = useState<RoomConnectionStage>("preparing");
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [connectionRetry, setConnectionRetry] = useState(0);
  const connectionAttemptRef = useRef(0);
  const roomRef = useRef<Room | null>(null);
  // Freshest LiveKit token (refreshed via /session); read at connect time so
  // a refresh never forces a reconnect by itself.
  const livekitTokenRef = useRef(livekitToken);
  const [exitKind, setExitKind] = useState<ExitKind | null>(null);
  const exitKindRef = useRef<ExitKind | null>(null);
  const intentionalDisconnectRef = useRef(false);
  // Host is ending the room: the server deletes the LiveKit room before
  // the API responds, so our own ROOM_DELETED disconnect arrives first.
  // Suppress the connection-error screen until the API verdict is known.
  const endingRoomRef = useRef(false);
  const transferReconnectRef = useRef(false);
  const endedDisconnectDuringEndRef = useRef(false);
  const [toasts, setToasts] = useState<RoomToast[]>([]);
  // Mirror of `toasts` so replacement is computed synchronously in the
  // same tick as the state change it describes (e.g. optimistic lock
  // status), never deferred behind a queued state updater.
  const toastsRef = useRef<RoomToast[]>([]);
  const toastTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const applyToasts = useCallback((next: RoomToast[], evicted: RoomToast[]) => {
    for (const toast of evicted) {
      const timer = toastTimers.current.get(toast.id);
      if (timer) clearTimeout(timer);
      toastTimers.current.delete(toast.id);
    }
    toastsRef.current = next;
    setToasts(next);
  }, []);

  const dismissToast = useCallback(
    (id: string) => {
      const { next, evicted } = removeRoomToast(toastsRef.current, id);
      if (evicted.length) applyToasts(next, evicted);
    },
    [applyToasts],
  );

  const pushToast = useCallback(
    (kind: RoomToast["kind"], text: string, key?: string) => {
      const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const { next, evicted } = upsertRoomToast(toastsRef.current, { id, kind, text, key });
      applyToasts(next, evicted);
      const timer = setTimeout(() => dismissToast(id), 5000);
      toastTimers.current.set(id, timer);
    },
    [applyToasts, dismissToast],
  );

  useEffect(
    () => () => {
      toastTimers.current.forEach((timer) => clearTimeout(timer));
      toastTimers.current.clear();
    },
    [],
  );

  // Media states — default mic to FALSE; we do NOT auto-start mic on connect
  const [isMicEnabled, setIsMicEnabled] = useState(false);
  const [isVideoEnabled, setIsVideoEnabled] = useState(false);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | "unsupported">(
    () => (typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported"),
  );
  const requestNotifications = useCallback(() => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      setNotificationPermission("unsupported");
      return;
    }
    void Notification.requestPermission()
      .then((permission) => setNotificationPermission(permission))
      .catch(() => setNotificationPermission(Notification.permission));
  }, []);
  const [qualityMode, setQualityMode] = useState<ScreenShareQualityMode>(() => loadShareQualityMode());
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  // Device prefs written by the pre-join UI; applied on join and kept in
  // sync when switching devices in-room.
  const [selectedMicId, setSelectedMicId] = useState(() => readDevicePrefs().micId ?? "");
  const [selectedCameraId, setSelectedCameraId] = useState(() => readDevicePrefs().cameraId ?? "");
  const [selectedSpeakerId, setSelectedSpeakerId] = useState(
    () => readDevicePrefs().speakerId ?? "",
  );
  const deviceList = useDeviceList();
  const [shareAudioInputId, setShareAudioInputId] = useState("");
  const playbackInputs = deviceList.microphones.filter(isPlaybackAudioInput);
  const playbackInput = playbackInputs.find((device) => device.deviceId === shareAudioInputId);
  // Desired mic/camera state, restored after retry/reconnect.
  const desiredMicRef = useRef(initialMedia?.micEnabled ?? false);
  const desiredCameraRef = useRef(initialMedia?.cameraEnabled ?? false);
  const appliedMediaRoomRef = useRef<Room | null>(null);
  const pendingActionsRef = useRef<Set<string>>(new Set());
  // Mic device / noise settings changed while muted: the existing
  // (muted) publication still holds the old device + constraints and
  // a plain unmute would resurrect them. Flag it so unmute recaptures.
  const pendingMicRecaptureRef = useRef(false);

  // Mic permission / error state
  // Nonce in the banner state: repeating the identical error still
  // remounts the banner and restarts its auto-dismiss timer instead of
  // inheriting the previous banner's remaining time.
  const [micError, setMicErrorState] = useState<{ text: string; nonce: number } | null>(null);
  const [cameraError, setCameraErrorState] = useState<{ text: string; nonce: number } | null>(
    null,
  );
  const setMicError = useCallback((text: string | null) => {
    setMicErrorState(text ? { text, nonce: Date.now() + Math.random() } : null);
  }, []);
  const setCameraError = useCallback((text: string | null) => {
    setCameraErrorState(text ? { text, nonce: Date.now() + Math.random() } : null);
  }, []);

  // Device error banners auto-dismiss; a newer error of the same type
  // replaces the old one (single state slot) and restarts the timer.
  useEffect(() => {
    if (!micError) return;
    const timer = setTimeout(() => setMicError(null), 8000);
    return () => clearTimeout(timer);
  }, [micError, setMicError]);
  useEffect(() => {
    if (!cameraError) return;
    const timer = setTimeout(() => setCameraError(null), 8000);
    return () => clearTimeout(timer);
  }, [cameraError, setCameraError]);

  // Participants state
  const [remoteParticipants, setRemoteParticipants] = useState<RemoteParticipant[]>([]);
  const [publicParticipants, setPublicParticipants] = useState<PublicParticipant[]>([]);

  // Room metadata. Title starts unknown (loading placeholder) so the header
  // never flips from room code to title.
  const [roomTitle, setRoomTitle] = useState<string | null>(null);
  const [isLocked, setIsLocked] = useState(false);
  const [hasRoomPassword, setHasRoomPassword] = useState(false);
  const [serverParticipantCount, setServerParticipantCount] = useState<number | null>(null);
  const [verifiedHostId, setVerifiedHostId] = useState<string | undefined>(
    initialSession.role === "host" ? initialSession.participantId : undefined,
  );
  const [roomCreatedAtMs, setRoomCreatedAtMs] = useState<number>(() => {
    const parsed = roomCreatedAt ? Date.parse(roomCreatedAt) : NaN;
    if (Number.isFinite(parsed)) return parsed;
    // Fallback until GET room info supplies createdAt: first-seen time,
    // persisted so the quota timer survives rejoin on this browser.
    if (typeof window !== "undefined") {
      try {
        const key = `addaroom-room-started:${roomCode.toLowerCase()}`;
        const stored = Number(localStorage.getItem(key));
        if (Number.isFinite(stored) && stored > 0) return stored;
        const now = Date.now();
        localStorage.setItem(key, String(now));
        return now;
      } catch {}
    }
    return Date.now();
  });
  const [hostActionError, setHostActionError] = useState<string | null>(null);
  const [isMicAllowed, setIsMicAllowed] = useState(true);
  const [isScreenShareAllowed, setIsScreenShareAllowed] = useState(true);

  // Modals & Panels
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [roomNotifications, setRoomNotifications] = useState<RoomNotification[]>([]);
  const notifiedMessageIds = useRef<Set<string>>(new Set());
  const notifiedParticipantEvents = useRef<Set<string>>(new Set());
  const notifiedRemoteMicEvents = useRef<Set<string>>(new Set());
  const [screenAudioAvailable, setScreenAudioAvailable] = useState<boolean | null>(null);
  const [shareAudioPoor, setShareAudioPoor] = useState(false);
  // Screenshot-able capture diagnostic ("stereo 48kHz · EC off …").
  const [shareAudioDiag, setShareAudioDiag] = useState<string | null>(null);
  // Viewer-side inbound share-audio bitrate/loss (Network stats panel).
  const [viewerShareAudio, setViewerShareAudio] = useState<string | null>(null);
  const [fullscreenFallbackNotice, setFullscreenFallbackNotice] = useState(false);
  const [isInviteOpen, setIsInviteOpen] = useState(false);
  const [isHostControlsOpen, setIsHostControlsOpen] = useState(false);
  const [isAddMediaOpen, setIsAddMediaOpen] = useState(false);
  const [isMovieStreamOpen, setIsMovieStreamOpen] = useState(false);
  const [mobileDrawer, setMobileDrawer] = useState<"participants" | "queue" | "chat" | null>(null);
  const [isNetworkPanelOpen, setIsNetworkPanelOpen] = useState(false);
  const [isDevicePanelOpen, setIsDevicePanelOpen] = useState(false);
  const [isHeaderMenuOpen, setIsHeaderMenuOpen] = useState(false);
  const [isLeaveConfirmOpen, setIsLeaveConfirmOpen] = useState(false);
  const [pendingKick, setPendingKick] = useState<PublicParticipant | null>(null);
  const [overlayConfig, setOverlayConfig] = useState<OverlayChatConfig>(loadOverlayConfig);
  const [isOverlaySettingsOpen, setIsOverlaySettingsOpen] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(OVERLAY_CONFIG_KEY, JSON.stringify(overlayConfig));
    } catch {}
  }, [overlayConfig]);

  // Hand raised status
  const [isHandRaised, setIsHandRaised] = useState(false);

  // Audio playback hook — handles iOS Safari audio unlock
  const { canPlayAudio, startAudio } = useAudioPlayback(room ?? undefined);
  const networkMetrics = useNetworkTelemetry(room ?? undefined);
  const hasLocalScreenAudio = !!room?.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.track;
  const activeMicTrack = room?.localParticipant.getTrackPublication(Track.Source.Microphone)?.track as LocalAudioTrack | undefined;

  // Noise filter (WebRTC & LiveKit Krisp AI) + fullscreen hooks
  const {
    isNoiseEnabled,
    isBrowserProcessingSupported,
    setNoiseEnabled,
    krispState,
    isKrispRequested,
    isKrispSupported,
    preloadKrisp,
    krispErrorMessage,
    krispPreloadFailed,
    toggleKrisp,
    setKrispEnabled,
    reapplyKrispIfNeeded,
    cleanupKrisp,
  } = useNoiseFilter({ room });
  const { isFullscreen, isSupported: isFullscreenSupported, toggleFullscreen } = useFullscreen();

  useEffect(() => {
    if (screenAudioAvailable !== true) return;
    const timer = window.setTimeout(() => setScreenAudioAvailable(null), 8000);
    return () => window.clearTimeout(timer);
  }, [screenAudioAvailable]);

  // Viewer-side share-audio stats while the Network panel is open:
  // inbound bitrate + packet loss from the share track's receiver, so
  // a "trash sound" screenshot shows whether packets arrive clean.
  useEffect(() => {
    if (!isNetworkPanelOpen) { setViewerShareAudio(null); return; }
    let previous: { receiver: RTCRtpReceiver; counters: InboundAudioCounters; at: number } | null = null;
    let cancelled = false;
    const sample = async () => {
      const sharer = remoteParticipants.find(
        (participant) => participant.getTrackPublication(Track.Source.ScreenShareAudio)?.track,
      );
      const track = sharer?.getTrackPublication(Track.Source.ScreenShareAudio)?.track as
        | { receiver?: RTCRtpReceiver }
        | undefined;
      const receiver = track?.receiver;
      if (!receiver?.getStats) {
        previous = null;
        if (!cancelled) setViewerShareAudio(null);
        return;
      }
      try {
        const counters = inboundAudioCounters(await receiver.getStats());
        if (cancelled) return;
        if (!counters) {
          previous = null;
          setViewerShareAudio(null);
          return;
        }
        const now = Date.now();
        const last = previous?.receiver === receiver ? previous : null;
        const kbps = last && now > last.at && counters.bytesReceived >= last.counters.bytesReceived
          ? Math.round(((counters.bytesReceived - last.counters.bytesReceived) * 8) / (now - last.at))
          : null;
        const signal = last ? inboundAudioSignalDb(last.counters, counters) : null;
        const level = signal === null ? "" : signal === -Infinity ? " · silent" : ` · signal ${signal} dBFS`;
        previous = { receiver, counters, at: now };
        const total = counters.packetsReceived + counters.packetsLost;
        const loss = total > 0 ? Math.round((counters.packetsLost / total) * 1000) / 10 : 0;
        setViewerShareAudio(
          `Share audio in: ${kbps === null ? "…" : `${kbps} kbps`} · loss ${loss}%${level}`,
        );
      } catch { /* stats unavailable during reconnect */ }
    };
    void sample();
    const timer = window.setInterval(() => void sample(), 2000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [isNetworkPanelOpen, remoteParticipants]);

  // Active speakers tracking
  const [speakingParticipantIds, setSpeakingParticipantIds] = useState<string[]>([]);
  // Voice-ducking trigger only: remote humans with a live mic. The
  // movie ingress / share-audio / self must never duck (see
  // isDuckingSpeaker) — active-speaker is level-based on any track.
  const [duckingSpeaking, setDuckingSpeaking] = useState(false);

  // Disconnect + stop tracks BEFORE showing any exit screen, so mic/camera
  // never stay live behind a dialog.
  const enterExit = useCallback(
    (kind: ExitKind, options?: { clearSession?: boolean }) => {
      if (exitKindRef.current) return;
      exitKindRef.current = kind;
      const currentRoom = roomRef.current;
      stopLocalTracks(currentRoom);
      try {
        currentRoom?.disconnect();
      } catch {}
      roomRef.current = null;
      setRoom(null);
      setConnected(false);
      setConnectingError(null);
      if (options?.clearSession) clearRoomSession(roomCode);
      setExitKind(kind);
    },
    [roomCode],
  );

  // Fetch minimal public room info: {code,title,status,capacity,
  // hasPassword,participantCount,createdAt,...}. The roster is derived from
  // LiveKit presence; a legacy `participants` array is used only as a merge
  // source for permissions when present.
  const fetchRoomInfoSeqRef = useRef(0);
  const fetchRoomInfo = useCallback(async () => {
    // Only the most recent fetch may apply its result; a slower earlier
    // response must not overwrite fresher state (e.g. lock status set from
    // a host action's own response).
    const seq = ++fetchRoomInfoSeqRef.current;
    try {
      const res = await fetchWithTimeout(`/api/rooms/${encodedRoomCode}`, { cache: "no-store" }, POLL_TIMEOUT_MS);
      const data = await res.json().catch(() => null);
      if (seq !== fetchRoomInfoSeqRef.current) return null;
      if (!res.ok) {
        const errorCode = data?.code || data?.error;
        if (errorCode === "ROOM_ENDED" || errorCode === "ROOM_EXPIRED") {
          enterExit("ended", { clearSession: true });
        }
        return null;
      }
      const info = (data?.room ?? data ?? {}) as Record<string, unknown>;
      if (typeof info.title === "string" && info.title) setRoomTitle(info.title);
      if (typeof info.status === "string") {
        setIsLocked(info.status === "locked");
        if (info.status === "ended") enterExit("ended", { clearSession: true });
      }
      if (typeof info.hasPassword === "boolean") setHasRoomPassword(info.hasPassword);
      if (typeof info.participantCount === "number") {
        setServerParticipantCount(info.participantCount);
      }
      if (typeof info.createdAt === "string") {
        const parsed = Date.parse(info.createdAt);
        if (Number.isFinite(parsed)) setRoomCreatedAtMs(parsed);
      }
      const hostId =
        typeof info.hostParticipantId === "string"
          ? info.hostParticipantId
          : typeof info.hostId === "string"
            ? info.hostId
            : undefined;
      if (hostId) setVerifiedHostId(hostId);
      if (Array.isArray(info.participants)) {
        const participants = info.participants as PublicParticipant[];
        setPublicParticipants(participants);
        const host = participants.find((participant) => participant.role === "host");
        if (host) setVerifiedHostId(host.id);
        const self = participants.find(
          (participant) => participant.id === session.participantId,
        );
        if (self) {
          setIsMicAllowed(!self.isMutedByHost);
          setIsScreenShareAllowed(self.canScreenShare);
        }
      }
      return info;
    } catch {
      return null;
    }
  }, [encodedRoomCode, enterExit, session.participantId]);

  useEffect(() => {
    void fetchRoomInfo();
  }, [fetchRoomInfo]);

  // Refresh the LiveKit token + role via /session (secret stays local).
  const refreshSession = useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetchWithTimeout(`/api/rooms/${encodedRoomCode}/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          participantId: session.participantId,
          sessionSecret: session.sessionSecret,
        }),
      }, POLL_TIMEOUT_MS);
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const errorCode = data?.code || data?.error;
        if (errorCode === "ROOM_ENDED" || errorCode === "ROOM_EXPIRED") {
          enterExit("ended", { clearSession: true });
        }
        return false;
      }
      if (typeof data?.livekitToken === "string") livekitTokenRef.current = data.livekitToken;
      const serverSession = (data?.session ?? {}) as Partial<ClientSession>;
      if (serverSession.role === "host" || serverSession.role === "member") {
        setSession((previous) => {
          const next = {
            ...previous,
            role: serverSession.role as ClientSession["role"],
            displayName: serverSession.displayName || previous.displayName,
            avatar: serverSession.avatar || previous.avatar,
          };
          saveRoomSession(next);
          return next;
        });
        if (serverSession.role === "host") setVerifiedHostId(session.participantId);
      }
      if (typeof data?.room?.createdAt === "string") {
        const parsed = Date.parse(data.room.createdAt);
        if (Number.isFinite(parsed)) setRoomCreatedAtMs(parsed);
      }
      return true;
    } catch {
      return false;
    }
  }, [encodedRoomCode, enterExit, session.participantId, session.sessionSecret]);

  // Keep a fresh token ready for retries (LiveKit tokens live ~2h).
  useEffect(() => {
    const timer = window.setInterval(() => void refreshSession(), 50 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [refreshSession]);

  const metadataHostId = [room?.localParticipant, ...remoteParticipants].find(
    (participant) => participant && parseParticipantMetadata(participant).isHost,
  )?.identity;
  const effectiveHostId =
    verifiedHostId ??
    metadataHostId ??
    (session.role === "host" ? session.participantId : undefined);

  // Host broadcasts: apply the payload immediately, then refetch room info
  // so lock/title/password/host state can never go stale.
  const handleHostCommand = useCallback(
    (packet: HostCommandPacket) => {
      switch (packet.action) {
        case "lock_state": {
          if (typeof packet.payload?.locked === "boolean") {
            setIsLocked(packet.payload.locked);
            pushToast(
              "info",
              packet.payload.locked
                ? "The host locked the room. No new participants can join."
                : "The host unlocked the room.",
              "host-action",
            );
          }
          break;
        }
        case "title_changed": {
          if (packet.payload?.title) {
            setRoomTitle(packet.payload.title);
            pushToast("info", `Room renamed to “${packet.payload.title}”.`, "host-action");
          }
          break;
        }
        case "password_state": {
          if (typeof packet.payload?.hasPassword === "boolean") {
            setHasRoomPassword(packet.payload.hasPassword);
            pushToast(
              "info",
              packet.payload.hasPassword
                ? "The host set a room password."
                : "The host removed the room password.",
              "host-action",
            );
          }
          break;
        }
        case "mute": {
          if (packet.targetParticipantId === session.participantId) {
            const muted = packet.payload?.muted;
            if (typeof muted === "boolean") {
              setIsMicAllowed(!muted);
              if (muted) desiredMicRef.current = false;
              pushToast(
                "info",
                muted
                  ? "The host muted your microphone."
                  : "The host allowed your microphone again.",
                "host-action",
              );
            }
          }
          break;
        }
        case "host_transferred": {
          const newHostId = packet.payload?.newHostId || packet.targetParticipantId;
          if (newHostId) {
            setVerifiedHostId(newHostId);
            setSession((previous) => {
              const next = {
                ...previous,
                role: (newHostId === previous.participantId
                  ? "host"
                  : "member") as ClientSession["role"],
              };
              saveRoomSession(next);
              return next;
            });
            pushToast(
              "info",
              newHostId === session.participantId
                ? "You are now the host."
                : "Host privileges were transferred.",
              "host-action",
            );
            // New host needs a roomAdmin token; old host needs a plain one.
            void refreshSession();
          }
          break;
        }
        default:
          break;
      }
      void fetchRoomInfo();
    },
    [fetchRoomInfo, pushToast, refreshSession, session.participantId],
  );

  // LiveKit data channel hook
  const {
    messages,
    activeReactions,
    typingUsers,
    raisedHands,
    kicked,
    ended,
    sendError,
    clearSendError,
    sendMessage,
    sendReaction,
    messageReactions,
    sendMessageReaction,
    sendTyping,
    toggleHandRaise,
    sendHostBroadcast,
    zoomers,
    sendZoomPresence,
  } = useRoomDataChannel(
    room ?? undefined,
    session.participantId,
    session.displayName,
    session.avatar,
    effectiveHostId,
    { onHostCommand: handleHostCommand },
  );

  const isHost = session.role === "host" || effectiveHostId === session.participantId;
  const hostParticipantId = effectiveHostId;

  // Roster from LiveKit presence (includes self), merged with any legacy
  // server roster details. This replaces the old unauthenticated roster.
  const rosterParticipants = useMemo<PublicParticipant[]>(() => {
    const serverById = new Map(publicParticipants.map((participant) => [participant.id, participant]));
    // The 🎬 Movie ingress is not a person: keep it out of the roster,
    // participant count, and host mute/kick/transfer lists.
    const liveParticipants = [
      ...(room?.localParticipant ? [room.localParticipant] : []),
      ...remoteParticipants,
    ].filter((participant) => !(participant ? isMovieParticipant(participant) : false));
    const roster = liveParticipants.map((participant) => {
      const server = serverById.get(participant.identity);
      const metadata = parseParticipantMetadata(participant);
      const sources = participant.permissions?.canPublishSources;
      const canScreenShare = sources
        ? sources.includes(Track.sourceToProto(Track.Source.ScreenShare))
        : (server?.canScreenShare ?? true);
      const isMutedByHost = sources
        ? !sources.includes(Track.sourceToProto(Track.Source.Microphone))
        : (server?.isMutedByHost ?? false);
      return {
        id: participant.identity,
        displayName: participant.name || server?.displayName || participant.identity,
        avatar: metadata.avatar || server?.avatar || participant.identity,
        role: (participant.identity === effectiveHostId ? "host" : "member") as PublicParticipant["role"],
        joinedAt: server?.joinedAt || new Date(0).toISOString(),
        canScreenShare,
        isMutedByHost,
      };
    });
    if (!roster.some((participant) => participant.id === session.participantId)) {
      roster.unshift({
        id: session.participantId,
        displayName: session.displayName,
        avatar: session.avatar,
        role: isHost ? "host" : "member",
        joinedAt: new Date(0).toISOString(),
        canScreenShare: isScreenShareAllowed,
        isMutedByHost: !isMicAllowed,
      });
    }
    return roster;
  }, [
    room,
    remoteParticipants,
    publicParticipants,
    effectiveHostId,
    session,
    isHost,
    isMicAllowed,
    isScreenShareAllowed,
  ]);

  const mediaQueue = useMediaQueue({
    room,
    isHost,
    localParticipantId: session.participantId,
    hostParticipantId,
    roomCode,
    sessionSecret: session.sessionSecret,
  });

  // Surface chat/media-queue failures as toasts.
  useEffect(() => {
    if (!sendError) return;
    pushToast("error", sendError, "chat-error");
    clearSendError();
  }, [sendError, clearSendError, pushToast]);

  useEffect(() => {
    if (!mediaQueue.lastError) return;
    pushToast("error", mediaQueue.lastError, "media-queue-error");
    mediaQueue.clearError();
  }, [mediaQueue.lastError, mediaQueue.clearError, pushToast]);

  const isChatVisible = isChatOpen || mobileDrawer === "chat";

  // Keep unread state and an in-room toast up-to-date without replaying the
  // notification for our locally optimistic message or duplicate renders.
  useEffect(() => {
    const newRemoteMessages = selectIncomingMessages(messages, session.participantId, notifiedMessageIds.current);
    if (!newRemoteMessages.length) return;
    newRemoteMessages.forEach((message) => notifiedMessageIds.current.add(message.id));
    while (notifiedMessageIds.current.size > 500) {
      const oldest = notifiedMessageIds.current.values().next().value;
      if (oldest === undefined) break;
      notifiedMessageIds.current.delete(oldest);
    }
    // Browser notification for the sharer watching in another app
    // (VLC etc.) or anyone with the tab hidden. No service-worker
    // push: this only fires while the room tab is alive.
    for (const message of newRemoteMessages) {
      const supported = typeof window !== "undefined" && "Notification" in window;
      if (
        shouldShowBrowserNotification({
          supported,
          permission: supported ? Notification.permission : "unsupported",
          masterEnabled: soundManager.isEnabled(),
          chatEnabled: soundManager.isChatEnabled(),
          fromOther: message.senderId !== session.participantId,
          documentHidden: typeof document !== "undefined" && document.hidden,
          isSharing: isScreenSharing,
        })
      ) {
        try {
          const notification = new Notification(message.senderName, {
            body: truncateNotificationBody(message.text),
            tag: `addaroom-chat-${message.id}`,
          });
          notification.onclick = () => {
            window.focus();
            notification.close();
          };
        } catch { /* notifications are best-effort */ }
      }
    }
    if (isChatVisible) return;
    // No top chat-toast banner: the mid-right overlay is the single
    // place messages float; only the unread badge counts them here.
    setUnreadCount((prev) => prev + newRemoteMessages.length);
  }, [messages, isChatVisible, session.participantId, isScreenSharing]);

  useEffect(() => {
    const timers = roomNotifications.map((notification) => {
      const delay = Math.max(0, notification.expiresAt - Date.now());
      return window.setTimeout(() => {
        setRoomNotifications((previous) => previous.filter((item) => item.id !== notification.id));
      }, delay);
    });
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [roomNotifications]);

  const dismissRoomNotification = useCallback((id: string) => {
    setRoomNotifications((previous) => previous.filter((notification) => notification.id !== id));
  }, []);

  const openChatFromNotification = useCallback((id: string) => {
    dismissRoomNotification(id);
    if (typeof window !== "undefined" && window.innerWidth < 1024) setMobileDrawer("chat");
    else setIsChatOpen(true);
    setUnreadCount(0);
  }, [dismissRoomNotification]);

  // Kicked / room ended: media is stopped first, then an in-app screen.
  useEffect(() => {
    if (kicked) enterExit("kicked", { clearSession: true });
    else if (ended) enterExit("ended", { clearSession: true });
  }, [kicked, ended, enterExit]);

  // Connect to LiveKit Room. This effect intentionally depends only on the
  // connection inputs and explicit retry counter, never on Room-derived state.
  useEffect(() => {
    let active = true;
    const attemptId = ++connectionAttemptRef.current;
    const lkRoom = new Room({
      adaptiveStream: true,
      dynacast: true,
      videoCaptureDefaults: {
        resolution: VideoPresets.h720.resolution,
        facingMode: "user",
      },
      audioCaptureDefaults: MIC_CAPTURE_OPTIONS,
      publishDefaults: {
        // DTX off for the mic: DTX silence/resume transitions are
        // heard as background-noise bursts. RED stays on (packet-loss
        // resilience, adds no noise). 48kbps mono voice is plenty.
        dtx: false,
        red: true,
        audioPreset: { maxBitrate: 48_000, priority: "high" },
        // Muted means the mic track actually stops (indicator off,
        // privacy) and unmute reacquires — combined with the
        // pending-recapture flag, device/noise changes made while
        // muted are what come back on unmute.
        stopMicTrackOnMute: true,
      },
    });
    const logDiagnostic = (message: string, error?: unknown) => {
      if (process.env.NODE_ENV !== "production") {
        console.debug(`[LiveKit][attempt:${attemptId}] ${message}`, error ?? "");
      }
    };
    logDiagnostic("Room instance created");
    const updateRemotes = () => {
      if (active) setRemoteParticipants(Array.from(lkRoom.remoteParticipants.values()));
    };
    const handleConnected = () => {
      if (!active) return;
      logDiagnostic("connection successful");
      roomRef.current = lkRoom;
      setRoom(lkRoom);
      setConnected(true);
      setConnectionStage("connected");
      setConnectingError(null);
      setIsReconnecting(false);
      updateRemotes();
    };
    const handleDisconnected = (reason?: unknown) => {
      logDiagnostic("room disconnected event", reason);
      if (!active || exitKindRef.current || intentionalDisconnectRef.current) return;
      if (transferReconnectRef.current) {
        // Host transfer revoked our old token server-side; reconnect as member.
        transferReconnectRef.current = false;
        roomRef.current = null; setRoom(null); setConnected(false);
        setConnectionStage("connecting");
        void refreshSession().then(() => setConnectionRetry((r) => r + 1));
        return;
      }
      const exit = classifyDisconnectReason(reason);
      if (exit === "duplicate") {
        // Same identity joined elsewhere (another tab/device). Keep the
        // stored session — the other tab is using it.
        enterExit("duplicate");
        return;
      }
      if (exit === "ended" && endingRoomRef.current) {
        // We asked for this: the end-room API deleted the media room and
        // its response is still in flight. Don't flash a connection
        // error; handleEndRoom shows the ended screen on success (or a
        // retryable error if ending somehow failed after the close).
        endedDisconnectDuringEndRef.current = true;
        roomRef.current = null;
        setRoom(null);
        setConnected(false);
        setIsReconnecting(false);
        return;
      }
      if (exit) {
        // Room ended by the host, or we were removed: clean exit screen,
        // never "Media Connection Error" with a retry into a dead room.
        enterExit(exit, { clearSession: true });
        return;
      }
      roomRef.current = null;
      setRoom(null);
      setConnected(false);
      setIsReconnecting(false);
      setConnectingError(describeDisconnectReason(reason));
      setConnectionStage("failed");
    };
    const handleReconnecting = () => {
      if (!active) return;
      logDiagnostic("room reconnecting");
      setIsReconnecting(true);
      setConnectionStage("reconnecting");
    };
    const handleReconnected = () => {
      if (!active) return;
      logDiagnostic("room reconnected");
      setIsReconnecting(false);
      setConnectionStage("connected");
      updateRemotes();
      // Resync authoritative state after a reconnect.
      void fetchRoomInfo();
      void refreshSession();
      setIsMicEnabled(lkRoom.localParticipant.isMicrophoneEnabled);
      setIsVideoEnabled(lkRoom.localParticipant.isCameraEnabled);
      setIsScreenSharing(lkRoom.localParticipant.isScreenShareEnabled);
      const pub = lkRoom.localParticipant.getTrackPublication(Track.Source.Microphone);
      if (pub?.track) {
        reapplyKrispIfNeeded(pub.track as LocalAudioTrack).catch((error) => {
          logDiagnostic("Krisp reapply failed after reconnect", error);
        });
      }
    };
    const handleParticipantConnected = (participant?: Participant) => {
      if (!active) return;
      const identity = participant?.identity;
      if (identity && identity !== session.participantId) {
        const eventKey = `join:${identity}:${attemptId}`;
        if (!notifiedParticipantEvents.current.has(eventKey)) {
          notifiedParticipantEvents.current.add(eventKey);
          while (notifiedParticipantEvents.current.size > 200) {
            const oldest = notifiedParticipantEvents.current.values().next().value;
            if (oldest === undefined) break;
            notifiedParticipantEvents.current.delete(oldest);
          }
          if (!(participant ? isMovieParticipant(participant) : false)) { soundManager.playJoin(); soundManager.vibrate(25); }
          setRoomNotifications((previous) =>
            capRoomNotifications([
              ...previous,
              {
                id: `participant:${eventKey}`,
                kind: "join" as const,
                senderName: participant?.name || identity,
                avatar: parseParticipantMetadata(participant).avatar || identity,
                text: (participant ? isMovieParticipant(participant) : false) ? "started streaming" : "joined the room",
                expiresAt: getRoomNotificationExpiry(),
              },
            ]),
          );
        }
      }
      updateRemotes();
      fetchRoomInfo();
    };
    const handleParticipantDisconnected = (participant?: Participant) => {
      if (!active) return;
      const identity = participant?.identity;
      if (identity && identity !== session.participantId) {
        const eventKey = `leave:${identity}:${attemptId}`;
        if (!notifiedParticipantEvents.current.has(eventKey)) {
          notifiedParticipantEvents.current.add(eventKey);
          while (notifiedParticipantEvents.current.size > 200) {
            const oldest = notifiedParticipantEvents.current.values().next().value;
            if (oldest === undefined) break;
            notifiedParticipantEvents.current.delete(oldest);
          }
          if (!(participant ? isMovieParticipant(participant) : false)) { soundManager.playLeave(); soundManager.vibrate(15); }
          setRoomNotifications((previous) =>
            capRoomNotifications([
              ...previous,
              {
                id: `participant:${eventKey}`,
                kind: "leave" as const,
                senderName: participant?.name || identity,
                avatar: parseParticipantMetadata(participant).avatar || identity,
                text: (participant ? isMovieParticipant(participant) : false) ? "stream ended" : "left the room",
                expiresAt: getRoomNotificationExpiry(),
              },
            ]),
          );
        }
      }
      updateRemotes();
      fetchRoomInfo();
    };
    const handleLocalTrackPublished = (pub: any) => {
      if (!active) return;
      setIsScreenSharing(lkRoom.localParticipant.isScreenShareEnabled);
      if (pub.source === Track.Source.Microphone) {
        setIsMicEnabled(true);
        if (pub.track) {
          reapplyKrispIfNeeded(pub.track as LocalAudioTrack).catch((error) => {
            logDiagnostic("Krisp reapply failed after publish", error);
          });
        }
      }
      if (pub.source === Track.Source.Camera) {
        setIsVideoEnabled(Boolean(pub.track) && !Boolean(pub.isMuted));
      }
      if (pub.source === Track.Source.ScreenShareAudio) setScreenAudioAvailable(true);
    };
    const handleLocalTrackUnpublished = (pub: any) => {
      if (!active) return;
      setIsScreenSharing(lkRoom.localParticipant.isScreenShareEnabled);
      if (pub.source === Track.Source.Microphone) {
        setIsMicEnabled(false);
        // Krisp preference is preserved across mute; it reapplies on the
        // next mic publish instead of being destroyed here.
      }
      if (pub.source === Track.Source.Camera) {
        setIsVideoEnabled(false);
      }
      if (pub.source === Track.Source.ScreenShareAudio) {
        setScreenAudioAvailable(false);
        setShareAudioDiag(null);
        setShareAudioPoor(false);
      }
      if (pub.source === Track.Source.ScreenShare) {
        // Browser "Stop sharing" ends the video track; make sure the
        // share-audio track does not stay published on its own.
        const audioPub = lkRoom.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
        if (audioPub?.track) {
          lkRoom.localParticipant.unpublishTrack(audioPub.track, true).catch(() => {});
          setScreenAudioAvailable(false);
          setShareAudioPoor(false);
        }
      }
    };
    const handleLocalTrackMuted = (pub: any, participant?: Participant) => {
      if (!active) return;
      if (participant && participant !== lkRoom.localParticipant) {
        if (pub.source === Track.Source.Microphone) {
          const eventKey = `${participant.identity}:muted`;
          notifiedRemoteMicEvents.current.delete(`${participant.identity}:unmuted`);
          if (!notifiedRemoteMicEvents.current.has(eventKey)) {
            notifiedRemoteMicEvents.current.add(eventKey);
            soundManager.playRemoteMicOff();
          }
        }
        updateRemotes();
        return;
      }
      if (pub.source === Track.Source.Microphone) setIsMicEnabled(false);
      if (pub.source === Track.Source.Camera) {
        setIsVideoEnabled(false);
      }
    };
    const handleLocalTrackUnmuted = (pub: any, participant?: Participant) => {
      if (!active) return;
      if (participant && participant !== lkRoom.localParticipant) {
        if (pub.source === Track.Source.Microphone) {
          const eventKey = `${participant.identity}:unmuted`;
          notifiedRemoteMicEvents.current.delete(`${participant.identity}:muted`);
          if (!notifiedRemoteMicEvents.current.has(eventKey)) {
            notifiedRemoteMicEvents.current.add(eventKey);
            soundManager.playRemoteMicOn();
          }
        }
        updateRemotes();
        return;
      }
      if (pub.source === Track.Source.Microphone) {
        setIsMicEnabled(true);
        // Krisp requested while muted sits in "pending"; unmuting an
        // existing publication must apply it (no new publish event).
        if (pub.track) {
          reapplyKrispIfNeeded(pub.track as LocalAudioTrack).catch((error) => {
            logDiagnostic("Krisp reapply failed after unmute", error);
          });
        }
      }
      if (pub.source === Track.Source.Camera) {
        setIsVideoEnabled(Boolean(pub.track) && !Boolean(pub.isMuted));
      }
    };
    const handleParticipantPermissionsChanged = (_previousPermissions: unknown, participant?: Participant) => {
      if (!active || participant && participant !== lkRoom.localParticipant) return;
      const sources = lkRoom.localParticipant.permissions?.canPublishSources;
      if (!sources) return;
      const micAllowed = sources.includes(Track.sourceToProto(Track.Source.Microphone));
      setIsMicAllowed(micAllowed);
      if (!micAllowed) desiredMicRef.current = false;
      setIsScreenShareAllowed(sources.includes(Track.sourceToProto(Track.Source.ScreenShare)));
    };
    const handleActiveSpeakersChanged = (speakers: Participant[]) => {
      if (!active) return;
      setSpeakingParticipantIds(speakers.map((speaker) => speaker.identity));
      setDuckingSpeaking(speakers.some((speaker) => {
        const mic = speaker.getTrackPublication(Track.Source.Microphone);
        return isDuckingSpeaker({
          isLocal: speaker === lkRoom.localParticipant,
          isMovie: isMovieParticipant(speaker),
          micLive: Boolean(mic?.track) && !mic?.isMuted,
        });
      }));
    };

    const connectionAttempt = createRoomConnectionAttempt(
      lkRoom,
      livekitUrl,
      livekitTokenRef.current,
      [
        { event: RoomEvent.Connected, handler: handleConnected },
        { event: RoomEvent.Disconnected, handler: handleDisconnected },
        { event: RoomEvent.Reconnecting, handler: handleReconnecting },
        { event: RoomEvent.SignalReconnecting, handler: handleReconnecting },
        { event: RoomEvent.Reconnected, handler: handleReconnected },
        { event: RoomEvent.ParticipantConnected, handler: handleParticipantConnected },
        { event: RoomEvent.ParticipantDisconnected, handler: handleParticipantDisconnected },
        { event: RoomEvent.LocalTrackPublished, handler: handleLocalTrackPublished },
        { event: RoomEvent.LocalTrackUnpublished, handler: handleLocalTrackUnpublished },
        { event: RoomEvent.TrackMuted, handler: handleLocalTrackMuted },
        { event: RoomEvent.TrackUnmuted, handler: handleLocalTrackUnmuted },
        { event: RoomEvent.ParticipantPermissionsChanged, handler: handleParticipantPermissionsChanged },
        { event: RoomEvent.ActiveSpeakersChanged, handler: handleActiveSpeakersChanged },
        { event: RoomEvent.ParticipantMetadataChanged, handler: updateRemotes },
      ],
    );

    const connectToRoom = async () => {
      logDiagnostic("connection attempt started");
      setConnectionStage("connecting");
      try {
        await connectionAttempt.connect();
        if (!active) {
          connectionAttempt.cleanup();
          return;
        }
        if (lkRoom.state !== "connected") {
          handleConnected();
        }
      } catch (err: any) {
        if (!active) return;
        logDiagnostic("connection failed", err);
        setConnectingError(err?.message || "Could not connect to media server.");
        setConnectionStage("failed");
        setConnected(false);
        roomRef.current = null;
        setRoom(null);
        connectionAttempt.cleanup();
      }
    };

    connectToRoom();

    return () => {
      logDiagnostic("connection effect cleanup");
      active = false;
      roomRef.current = roomRef.current === lkRoom ? null : roomRef.current;
      if (roomRef.current === null) setRoom(null);
      connectionAttempt.cleanup();
    };
  }, [livekitUrl, fetchRoomInfo, refreshSession, enterExit, cleanupKrisp, reapplyKrispIfNeeded, connectionRetry]);

  useEffect(
    () => () => {
      cleanupKrisp().catch(() => {});
    },
    [cleanupKrisp],
  );

  // Tab close / refresh: disconnect LiveKit presence immediately.
  // NOTE: we deliberately do NOT sendBeacon the /leave endpoint here.
  // Server session verification requires leftAt to be null, so a beacon
  // leave on pagehide would break refresh-reconnect (and host resume)
  // because /session cannot reactivate a left participant. Presence/host
  // promotion on tab close therefore relies on the LiveKit disconnect;
  // explicit Leave (below) is the only path that marks leftAt.
  useEffect(() => {
    const handlePageHide = () => {
      const currentRoom = roomRef.current;
      if (!currentRoom) return;
      stopLocalTracks(currentRoom);
      try {
        currentRoom.disconnect();
      } catch {}
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      // Restored from BFCache after pagehide disconnected us: reconnect.
      if (event.persisted && !exitKindRef.current) {
        intentionalDisconnectRef.current = false;
        setConnectingError(null);
        setConnectionRetry((retry) => retry + 1);
      }
    };
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, []);

  // ---- Media toggle handlers ----

  // Mic processing: Krisp replaces browser NS (stacking smears
  // speech); AGC off while any cancellation is on (no noise pumping);
  // echo cancellation + voice isolation on. See micCaptureProcessing.
  const getMicCaptureOptions = useCallback(
    (noiseEnabled: boolean, deviceId?: string): AudioCaptureOptions => ({
      // After Krisp failed / on unsupported browsers, capture with
      // browser NS on even though the Krisp pref is still saved.
      ...micCaptureProcessing(noiseEnabled, effectiveKrispRequested(krispState, isKrispRequested)),
      ...(deviceId ? { deviceId } : {}),
    }),
    [isKrispRequested, krispState],
  );

  const withPendingGuard = useCallback(
    async (key: string, action: () => Promise<void>) => {
      if (pendingActionsRef.current.has(key)) return;
      pendingActionsRef.current.add(key);
      try {
        await action();
      } finally {
        pendingActionsRef.current.delete(key);
      }
    },
    [],
  );

  const micErrorMessage = (err: any, fallback: string) =>
    err?.name === "NotAllowedError"
      ? "Microphone permission denied. Please allow microphone access in your browser settings."
      : err?.name === "NotFoundError" || err?.name === "OverconstrainedError"
        ? "That microphone is no longer available."
        : err?.name === "NotReadableError"
          ? "Microphone is in use by another app."
          : fallback;

  const cameraErrorMessage = (err: any, fallback: string) =>
    err?.name === "NotAllowedError"
      ? "Camera permission denied. Please allow camera access in your browser settings."
      : err?.name === "NotFoundError" || err?.name === "OverconstrainedError"
        ? "That camera is no longer available."
        : err?.name === "NotReadableError"
          ? "Camera is in use by another app."
          : fallback;

  /** Enables the mic, falling back to the default device if the saved one is gone. */
  const enableMicrophoneWithFallback = useCallback(
    async (targetRoom: Room, deviceId: string) => {
      // Device/noise changed while muted (or the muted publication is
      // on a different device than now selected): a plain unmute
      // would resurrect the old device + constraints. Drop the muted
      // publication so enabling recaptures with current settings.
      const existing = targetRoom.localParticipant.getTrackPublication(Track.Source.Microphone);
      if (existing?.track && existing.isMuted) {
        const currentDeviceId = existing.track.mediaStreamTrack?.getSettings?.().deviceId;
        if (pendingMicRecaptureRef.current || (deviceId && currentDeviceId && currentDeviceId !== deviceId)) {
          await targetRoom.localParticipant.unpublishTrack(existing.track, true).catch(() => {});
        }
      }
      try {
        await targetRoom.localParticipant.setMicrophoneEnabled(
          true,
          getMicCaptureOptions(isNoiseEnabled, deviceId || undefined),
        );
        pendingMicRecaptureRef.current = false;
      } catch (err: any) {
        if (err?.name === "OverconstrainedError") {
          // Exact AEC unsupported on this device (or the saved device
          // rejects the constraints): retry with AEC as a strong
          // preference rather than leaving the user mic-less.
          try {
            await targetRoom.localParticipant.setMicrophoneEnabled(true, {
              ...getMicCaptureOptions(isNoiseEnabled, deviceId || undefined),
              echoCancellation: true,
            });
            pendingMicRecaptureRef.current = false;
            return;
          } catch (retryErr: any) {
            if (!deviceId || (retryErr?.name !== "OverconstrainedError" && retryErr?.name !== "NotFoundError")) {
              throw retryErr;
            }
            // Still failing with the saved device: fall through to
            // the default device below.
          }
        } else if (!(deviceId && err?.name === "NotFoundError")) {
          throw err;
        }
        await targetRoom.localParticipant.setMicrophoneEnabled(
          true,
          getMicCaptureOptions(isNoiseEnabled),
        );
        pendingMicRecaptureRef.current = false;
        setSelectedMicId("");
        writeDevicePrefs({ micId: "" });
        pushToast("info", "Saved microphone was unavailable; using the default microphone.", "device-mic");
      }
    },
    [getMicCaptureOptions, isNoiseEnabled, pushToast],
  );

  const enableCameraWithFallback = useCallback(
    async (targetRoom: Room, deviceId: string) => {
      try {
        await targetRoom.localParticipant.setCameraEnabled(
          true,
          deviceId ? { deviceId } : { facingMode },
        );
      } catch (err: any) {
        if (err?.name === "OverconstrainedError" || (deviceId && err?.name === "NotFoundError")) {
          // The saved camera / facing constraint cannot be satisfied:
          // retry the default camera. NEVER touch the microphone here
          // (a copy-paste once turned the mic live when the camera
          // failed — a privacy bug).
          await targetRoom.localParticipant.setCameraEnabled(true, deviceId ? { facingMode } : {});
          if (deviceId) {
            setSelectedCameraId("");
            writeDevicePrefs({ cameraId: "" });
            pushToast("info", "Saved camera was unavailable; using the default camera.", "device-camera");
          }
          return;
        }
        throw err;
      }
    },
    [facingMode, pushToast],
  );

  const applySpeakerPreference = useCallback(
    async (targetRoom: Room, speakerId: string) => {
      const roomWithSink = targetRoom as Room & {
        switchActiveDevice?: (kind: string, deviceId: string) => Promise<boolean>;
      };
      if (typeof roomWithSink.switchActiveDevice === "function") {
        await roomWithSink.switchActiveDevice("audiooutput", speakerId);
        return;
      }
      // Fallback: route every rendered audio element via setSinkId.
      const elements = Array.from(document.querySelectorAll("audio"));
      await Promise.all(
        elements.map(async (element) => {
          const sinkElement = element as HTMLAudioElement & {
            setSinkId?: (id: string) => Promise<void>;
          };
          if (typeof sinkElement.setSinkId === "function") {
            await sinkElement.setSinkId(speakerId);
          }
        }),
      );
    },
    [],
  );

  const micUsesPlaybackInput = (micId: string) =>
    Boolean(playbackInput &&
      room?.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.track &&
      (micId || deviceList.microphones[0]?.deviceId) === playbackInput.deviceId);

  const handleToggleMic = () =>
    withPendingGuard("mic", async () => {
      if (!room) return;
      setMicError(null);
      // Derive from the actual publication, not React state, so rapid
      // toggles and host mutes cannot desync the UI.
      const next = !room.localParticipant.isMicrophoneEnabled;
      if (next && !isMicAllowed) {
        setMicError(
          "The host has muted your microphone. Ask the host to allow microphone access before unmuting.",
        );
        return;
      }
      if (next && micUsesPlaybackInput(selectedMicId)) {
        setMicError("Select your physical microphone in Devices. The playback input is already being shared.");
        return;
      }
      try {
        if (next) await enableMicrophoneWithFallback(room, selectedMicId);
        else await room.localParticipant.setMicrophoneEnabled(false);
        desiredMicRef.current = next;
        setIsMicEnabled(room.localParticipant.isMicrophoneEnabled);
        soundManager.unlock();
        soundManager.vibrate(15);
        if (next) soundManager.playMicOn();
        else soundManager.playMicOff();
        if (next) {
          const pub = room.localParticipant.getTrackPublication(Track.Source.Microphone);
          if (pub?.track) {
            reapplyKrispIfNeeded(pub.track as LocalAudioTrack).catch(() => {});
          }
        }
      } catch (err: any) {
        console.warn("Failed to toggle mic:", err);
        soundManager.vibrate([30, 40, 30]);
        setMicError(micErrorMessage(err, "Could not access microphone. Please check your device."));
        setIsMicEnabled(room.localParticipant.isMicrophoneEnabled);
      }
    });

  const handleToggleNoiseCancellation = () => {
    const on = isNoiseEnabled || isKrispRequested;
    if (room && !room.localParticipant.isMicrophoneEnabled) pendingMicRecaptureRef.current = true;
    setNoiseEnabled(!on);
    void setKrispEnabled(!on);
    pushToast("info", on ? "Noise cancellation off." : "Noise cancellation on — friends hear only your voice.", "device-mic");
  };

  const handleToggleNoise = () =>
    withPendingGuard("noise", async () => {
      if (!room) return;
      const next = !isNoiseEnabled;
      const wasMicEnabled = room.localParticipant.isMicrophoneEnabled;
      const publication = room.localParticipant.getTrackPublication(Track.Source.Microphone);
      try {
        if (wasMicEnabled && publication?.track) {
          await room.localParticipant.unpublishTrack(publication.track, true);
          await room.localParticipant.setMicrophoneEnabled(
            true,
            getMicCaptureOptions(next, selectedMicId || undefined),
          );
          const nextPublication = room.localParticipant.getTrackPublication(Track.Source.Microphone);
          if (nextPublication?.track) {
            await reapplyKrispIfNeeded(nextPublication.track as LocalAudioTrack);
          }
        }
        if (!wasMicEnabled) pendingMicRecaptureRef.current = true;
        setNoiseEnabled(next);
        pushToast(
          "info",
          next
            ? "Noise suppression on. Auto-gain off so background noise never pumps."
            : "Noise suppression off. Echo cancellation stays on.",
          "device-mic",
        );
      } catch (err) {
        console.warn("Failed to apply microphone noise reduction setting:", err);
        // Restore the previous mic setup so the user is never stranded muted.
        if (wasMicEnabled && !room.localParticipant.isMicrophoneEnabled) {
          try {
            await room.localParticipant.setMicrophoneEnabled(
              true,
              getMicCaptureOptions(isNoiseEnabled, selectedMicId || undefined),
            );
            const restored = room.localParticipant.getTrackPublication(Track.Source.Microphone);
            if (restored?.track) await reapplyKrispIfNeeded(restored.track as LocalAudioTrack);
          } catch (restoreError) {
            console.error("Failed to restore microphone after noise change:", restoreError);
            setMicError("Microphone could not be restored. Toggle the mic to retry.");
          }
        }
        setIsMicEnabled(room.localParticipant.isMicrophoneEnabled);
      }
    });

  const handleSelectMicrophone = (deviceId: string) =>
    withPendingGuard("mic-device", async () => {
      if (micUsesPlaybackInput(deviceId)) {
        pushToast("error", "Choose your physical microphone. This playback input is already being shared.", "device-mic");
        return;
      }
      const previousDeviceId = selectedMicId;
      if (!room || !room.localParticipant.isMicrophoneEnabled) {
        // Applies on unmute via recapture, not the old muted track.
        pendingMicRecaptureRef.current = true;
        setSelectedMicId(deviceId);
        writeDevicePrefs({ micId: deviceId });
        return;
      }
      if (deviceId === previousDeviceId) return;
      const publication = room.localParticipant.getTrackPublication(Track.Source.Microphone);
      try {
        if (publication?.track) await room.localParticipant.unpublishTrack(publication.track, true);
        await room.localParticipant.setMicrophoneEnabled(
          true,
          getMicCaptureOptions(isNoiseEnabled, deviceId || undefined),
        );
        setSelectedMicId(deviceId);
        writeDevicePrefs({ micId: deviceId });
        setIsMicEnabled(true);
        const nextPublication = room.localParticipant.getTrackPublication(Track.Source.Microphone);
        if (nextPublication?.track) {
          await reapplyKrispIfNeeded(nextPublication.track as LocalAudioTrack);
        }
        setMicError(null);
        pushToast("success", "Microphone switched.", "device-mic");
      } catch (error: any) {
        // Restore the previous microphone.
        try {
          if (!room.localParticipant.isMicrophoneEnabled) {
            await room.localParticipant.setMicrophoneEnabled(
              true,
              getMicCaptureOptions(isNoiseEnabled, previousDeviceId || undefined),
            );
            const restored = room.localParticipant.getTrackPublication(Track.Source.Microphone);
            if (restored?.track) await reapplyKrispIfNeeded(restored.track as LocalAudioTrack);
          }
          setMicError(
            `${micErrorMessage(error, "Could not switch microphones.")} Restored your previous microphone.`,
          );
        } catch {
          setMicError("Could not switch microphones, and the previous one could not be restored. Toggle the mic to retry.");
        }
        setSelectedMicId(previousDeviceId);
        setIsMicEnabled(room.localParticipant.isMicrophoneEnabled);
      }
    });

  const handleSelectCamera = (deviceId: string) =>
    withPendingGuard("camera-device", async () => {
      const previousDeviceId = selectedCameraId;
      if (!room || !room.localParticipant.isCameraEnabled) {
        setSelectedCameraId(deviceId);
        writeDevicePrefs({ cameraId: deviceId });
        return;
      }
      if (deviceId === previousDeviceId) return;
      try {
        await room.localParticipant.setCameraEnabled(false);
        await room.localParticipant.setCameraEnabled(
          true,
          deviceId ? { deviceId } : { facingMode },
        );
        setSelectedCameraId(deviceId);
        writeDevicePrefs({ cameraId: deviceId });
        setIsVideoEnabled(true);
        setCameraError(null);
        pushToast("success", "Camera switched.", "device-camera");
      } catch (error: any) {
        try {
          if (!room.localParticipant.isCameraEnabled) {
            await room.localParticipant.setCameraEnabled(
              true,
              previousDeviceId ? { deviceId: previousDeviceId } : { facingMode },
            );
          }
          setCameraError(
            `${cameraErrorMessage(error, "Could not switch cameras.")} Restored your previous camera.`,
          );
        } catch {
          setCameraError("Could not switch cameras, and the previous one could not be restored. Toggle the camera to retry.");
        }
        setSelectedCameraId(previousDeviceId);
        setIsVideoEnabled(room.localParticipant.isCameraEnabled);
      }
    });

  const handleSelectSpeaker = (deviceId: string) =>
    withPendingGuard("speaker-device", async () => {
      const previousDeviceId = selectedSpeakerId;
      const output = deviceId
        ? deviceList.speakers.find((device) => device.deviceId === deviceId)
        : deviceList.speakers[0];
      if (playbackInput && output &&
        room?.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.track &&
        isMonitoredSpeaker(playbackInput.label, output.label)) {
        pushToast("error", "Choose a different room speaker so incoming voices are not sent back through the share.", "device-speaker");
        return;
      }
      if (!room) {
        setSelectedSpeakerId(deviceId);
        writeDevicePrefs({ speakerId: deviceId });
        return;
      }
      try {
        await applySpeakerPreference(room, deviceId);
        setSelectedSpeakerId(deviceId);
        writeDevicePrefs({ speakerId: deviceId });
        pushToast("success", "Speaker switched.", "device-speaker");
      } catch {
        try {
          await applySpeakerPreference(room, previousDeviceId);
        } catch {}
        setSelectedSpeakerId(previousDeviceId);
        pushToast("error", "Could not switch speaker. Restored the previous output.", "device-speaker");
      }
    });

  const handleToggleVideo = () =>
    withPendingGuard("camera", async () => {
      if (!room) return;
      setCameraError(null);
      const next = !room.localParticipant.isCameraEnabled;
      try {
        if (next) await enableCameraWithFallback(room, selectedCameraId);
        else await room.localParticipant.setCameraEnabled(false);
        desiredCameraRef.current = next;
        setIsVideoEnabled(room.localParticipant.isCameraEnabled);
      } catch (err: any) {
        console.warn("Failed to toggle camera:", err);
        setCameraError(cameraErrorMessage(err, "Could not access camera. Please check your device."));
        setIsVideoEnabled(room.localParticipant.isCameraEnabled);
      }
    });

  const handleFlipCamera = () =>
    withPendingGuard("camera-flip", async () => {
      if (!room || !room.localParticipant.isCameraEnabled) return;
      const previousFacing = facingMode;
      const nextFacing = facingMode === "user" ? "environment" : "user";
      try {
        await room.localParticipant.setCameraEnabled(false);
        await room.localParticipant.setCameraEnabled(true, { facingMode: nextFacing });
        setFacingMode(nextFacing);
        setSelectedCameraId("");
        writeDevicePrefs({ cameraId: "" });
        setIsVideoEnabled(true);
      } catch (err: any) {
        // Restore the previous camera instead of stranding video off.
        try {
          if (!room.localParticipant.isCameraEnabled) {
            await room.localParticipant.setCameraEnabled(true, { facingMode: previousFacing });
          }
          setCameraError(
            `${cameraErrorMessage(err, "Could not flip camera.")} Restored your previous camera.`,
          );
        } catch {
          setCameraError("Could not flip camera, and the previous camera could not be restored. Toggle the camera to retry.");
        }
        setFacingMode(previousFacing);
        setIsVideoEnabled(room.localParticipant.isCameraEnabled);
      }
    });

  // Apply desired mic/camera (pre-join choices first, then whatever was on
  // before a disconnect) once per Room instance, using saved device prefs.
  useEffect(() => {
    if (!room || appliedMediaRoomRef.current === room) return;
    appliedMediaRoomRef.current = room;
    const applyDesiredMedia = async () => {
      const prefs = readDevicePrefs();
      if (prefs.speakerId) {
        applySpeakerPreference(room, prefs.speakerId).catch(() => {
          pushToast("error", "Saved speaker was unavailable; using the default output.", "device-speaker");
        });
      }
      if (desiredCameraRef.current && !room.localParticipant.isCameraEnabled) {
        try {
          await enableCameraWithFallback(room, prefs.cameraId ?? selectedCameraId);
          setIsVideoEnabled(room.localParticipant.isCameraEnabled);
        } catch (error: any) {
          setCameraError(
            cameraErrorMessage(
              error,
              "Could not start your camera. Use the camera control to retry.",
            ),
          );
        }
      }
      if (desiredMicRef.current && !room.localParticipant.isMicrophoneEnabled) {
        if (!isMicAllowed) {
          setMicError("The host has muted your microphone, so it stayed off.");
        } else {
          try {
            await enableMicrophoneWithFallback(room, prefs.micId ?? selectedMicId);
            setIsMicEnabled(room.localParticipant.isMicrophoneEnabled);
            const pub = room.localParticipant.getTrackPublication(Track.Source.Microphone);
            if (pub?.track) reapplyKrispIfNeeded(pub.track as LocalAudioTrack).catch(() => {});
          } catch (error: any) {
            setMicError(
              micErrorMessage(
                error,
                "Could not start your microphone. Use the microphone control to retry.",
              ),
            );
          }
        }
      }
    };
    void applyDesiredMedia();
    // selected* ids are initial prefs; re-running on switch would fight the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, isMicAllowed, enableCameraWithFallback, enableMicrophoneWithFallback, applySpeakerPreference, pushToast, reapplyKrispIfNeeded]);

  const allowPlaybackInputSelection = () =>
    withPendingGuard("share-audio-devices", async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        try {
          await deviceList.refreshDevices();
        } finally {
          stream.getTracks().forEach((track) => track.stop());
        }
      } catch {
        pushToast("error", "Allow audio device access in your browser to list playback inputs.", "screen-share-audio");
      }
    });

  const playbackRoutingAllowed = (targetRoom: Room, input: MediaDeviceInfo) => {
    const output = selectedSpeakerId
      ? deviceList.speakers.find((device) => device.deviceId === selectedSpeakerId)
      : deviceList.speakers[0];
    if (output && isMonitoredSpeaker(input.label, output.label)) {
      pushToast("error", "Choose a separate room speaker so incoming voices are not captured by the screen audio input.", "screen-share-audio");
      return false;
    }
    const mic = targetRoom.localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack;
    if (targetRoom.localParticipant.isMicrophoneEnabled &&
      (mic?.label === input.label || mic?.getSettings().deviceId === input.deviceId)) {
      pushToast("error", "Choose your physical microphone before sharing this playback input.", "screen-share-audio");
      return false;
    }
    return true;
  };

  const reportShareAudio = (targetRoom: Room, settings: ShareAudioSettings, displaySurface?: string, usesPlaybackInput = false) => {
    const audio = targetRoom.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.track;
    if (!audio) return;
    const captureSettings: ShareAudioSettings = {
      ...settings,
      source: usesPlaybackInput ? "playback input" : undefined,
      displaySurface,
    };
    console.info("[AddaRoom] share audio settings", captureSettings);
    void boostShareAudioSender((audio as { sender?: RTCRtpSender }).sender);
    const diag = describeShareAudio(captureSettings);
    const quality = shareAudioQuality(captureSettings);
    setScreenAudioAvailable(true);
    setShareAudioDiag(diag);
    setShareAudioPoor(quality === "poor");
    pushToast(quality === "poor" ? "error" : quality === "good" ? "success" : "info", diag, "screen-share-audio");
    if ((usesPlaybackInput || displaySurface !== "browser") && targetRoom.localParticipant.isMicrophoneEnabled) {
      pushToast("info", "Your mic is on during desktop audio sharing. Use headphones if others hear feedback.", "screen-share-feedback");
    }
  };

  const handleAddScreenAudio = () =>
    withPendingGuard("screen-share", async () => {
      if (!room || !playbackInput || !isScreenShareAllowed) return;
      const participant = room.localParticipant;
      const display = participant.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack;
      if (!display || participant.getTrackPublication(Track.Source.ScreenShareAudio)?.track) return;
      if (!playbackRoutingAllowed(room, playbackInput)) return;
      try {
        const settings = await publishScreenPlaybackAudio(participant, qualityMode, display, () => capturePlaybackAudio(playbackInput));
        reportShareAudio(room, settings, (display.getSettings() as ShareAudioSettings).displaySurface, true);
      } catch (error) {
        console.warn("Failed to add screen audio:", error);
        pushToast("error", "Could not capture the selected playback input. Check the browser permission and audio device.", "screen-share-audio");
      }
    });

  const handleToggleScreenShare = () =>
    withPendingGuard("screen-share", async () => {
      if (!room) return;
      const next = !room.localParticipant.isScreenShareEnabled;
      if (next && !isScreenShareAllowed) {
        pushToast("error", "The host has disabled screen sharing for you.", "screen-share");
        setHostActionError("The host has disabled screen sharing for you.");
        return;
      }
      try {
        if (next) {
          if (shareAudioInputId && !playbackInput) {
            pushToast("error", "That playback input is unavailable. Reconnect it or choose Browser picker in Devices.", "screen-share-audio");
            return;
          }
          if (playbackInput && !playbackRoutingAllowed(room, playbackInput)) return;
          // Ask once, in the click gesture, so chat messages can
          // notify the sharer while they watch in another app.
          if (notificationPermission === "default") requestNotifications();
          // Direct getDisplayMedia + publishTrack: the SDK's
          // setScreenShareEnabled drops windowAudio, so VLC/window
          // shares never got the system-audio offer. Stop still uses
          // setScreenShareEnabled(false) below.
          const shareStart = await startScreenShareDirect(room.localParticipant, qualityMode, {
            capturePlayback: playbackInput ? () => capturePlaybackAudio(playbackInput) : undefined,
          });
          setIsScreenSharing(room.localParticipant.isScreenShareEnabled);
          if (shareStart.audioSettings) {
            reportShareAudio(room, shareStart.audioSettings, shareStart.displaySurface ?? undefined, !!playbackInput);
          } else {
            setScreenAudioAvailable(false);
            pushToast(
              "error",
              isFirefoxBrowser()
                ? "Firefox shared video only. Open Devices and add a playback input for PC sound."
                : "The browser shared video only. For YouTube, share its browser tab with “Share tab audio” enabled, or add a playback input in Devices.",
              "screen-share-audio",
            );
          }
          if (!room.localParticipant.isScreenShareEnabled) {
            pushToast("error", "Screen sharing did not start. Check the browser picker and try again.", "screen-share");
          }
        } else {
          await room.localParticipant.setScreenShareEnabled(false);
          setIsScreenSharing(false);
          setScreenAudioAvailable(null);
          setShareAudioPoor(false);
          setShareAudioDiag(null);
        }
      } catch (err: any) {
        console.warn("Failed to toggle screen share:", err);
        setIsScreenSharing(room.localParticipant.isScreenShareEnabled);
        if (next) {
          pushToast(
            "error",
            err?.name === "NotAllowedError"
              ? "Screen sharing was cancelled or denied. Allow screen capture in the browser picker to share."
              : playbackInput
                ? "Could not start sharing with the selected screen audio input. Check the browser permissions and try again."
              : "Screen sharing failed to start. Your browser or device may not support it here.",
            "screen-share",
          );
        } else {
          pushToast("error", "Could not stop screen sharing. Try again.", "screen-share");
        }
      }
    });

  const handleChangeQualityMode = useCallback(
    (mode: ScreenShareQualityMode) => {
      setQualityMode(mode);
      saveShareQualityMode(mode);
      if (mode === "movie" && !roomRef.current?.localParticipant.isScreenShareEnabled) {
        pushToast(
          "info",
          "Movie mode: share the VLC window or movie tab, and enable audio in the browser picker so everyone hears the film.",
          "screen-share",
        );
      }
      if (roomRef.current?.localParticipant.isScreenShareEnabled) {
        pushToast(
          "info",
          "Share quality changed. Restart screen sharing to apply the new quality.",
          "screen-share",
        );
      }
    },
    [pushToast],
  );

  const handleFullscreenAction = () => {
    if (isFullscreenSupported) {
      void toggleFullscreen();
      return;
    }
    setFullscreenFallbackNotice(true);
    window.setTimeout(() => setFullscreenFallbackNotice(false), 6000);
  };

  const handleToggleHandRaise = () => {
    const next = !isHandRaised;
    soundManager.vibrate(next ? 20 : 10);
    setIsHandRaised(next);
    void toggleHandRaise(isHandRaised);
  };

  // ---- Host action handlers ----

  const roomApiPost = useCallback(
    async (
      path: string,
      body: Record<string, unknown>,
    ): Promise<{ ok: boolean; data: any; error: string | null }> => {
      try {
        const res = await fetchWithTimeout(`/api/rooms/${encodedRoomCode}/${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            participantId: session.participantId,
            sessionSecret: session.sessionSecret,
            ...body,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          return {
            ok: false,
            data,
            error:
              (typeof data?.message === "string" && data.message) ||
              (typeof data?.error === "string" && !/^[A-Z_]+$/.test(data.error)
                ? data.error
                : null) ||
              "The action did not complete. Please try again.",
          };
        }
        return { ok: true, data, error: null };
      } catch (err) {
        return {
          ok: false,
          data: null,
          error: isFetchTimeoutError(err)
            ? REQUEST_TIMEOUT_MESSAGE
            : "Network error. Check your connection and try again.",
        };
      }
    },
    [encodedRoomCode, session.participantId, session.sessionSecret],
  );

  const hostActionFailed = useCallback(
    (message: string) => {
      soundManager.vibrate([30, 40, 30]);
      setHostActionError(message);
      pushToast("error", message, "host-action");
    },
    [pushToast],
  );

  // Pending feedback shares the host-action key and is pushed in the same
  // tick as the optimistic status change, so the banner replaces the
  // previous action's result immediately instead of contradicting the
  // new status while the API request is in flight.
  const hostActionPending = useCallback(
    (message: string) => {
      setHostActionError(null);
      pushToast("info", message, "host-action");
    },
    [pushToast],
  );

  const hostActionSucceeded = useCallback(
    (message: string) => {
      soundManager.vibrate(20);
      setHostActionError(null);
      pushToast("success", message, "host-action");
    },
    [pushToast],
  );

  const handleUpdateLock = async (locked: boolean): Promise<boolean> => {
    const previous = isLocked;
    setIsLocked(locked); // optimistic
    hostActionPending(locked ? "Locking room…" : "Unlocking room…");
    const { ok, data, error } = await roomApiPost("lock", { locked });
    if (!ok) {
      setIsLocked(previous);
      hostActionFailed(error || "Could not update the room lock.");
      return false;
    }
    // Apply the authoritative status from the response in the same update
    // as the feedback toast; no follow-up refetch that could lag or race.
    setIsLocked(typeof data?.status === "string" ? data.status === "locked" : locked);
    hostActionSucceeded(locked ? "Room locked." : "Room unlocked.");
    void sendHostBroadcast("lock_state", undefined, { locked });
    return true;
  };

  const handleUpdateTitle = async (newTitle: string): Promise<boolean> => {
    const previous = roomTitle;
    setRoomTitle(newTitle); // optimistic
    hostActionPending("Renaming room…");
    const { ok, data, error } = await roomApiPost("title", { title: newTitle });
    if (!ok) {
      setRoomTitle(previous);
      hostActionFailed(error || "Could not rename the room.");
      return false;
    }
    setRoomTitle(typeof data?.title === "string" && data.title ? data.title : newTitle);
    hostActionSucceeded("Room title updated.");
    void sendHostBroadcast("title_changed", undefined, { title: newTitle });
    return true;
  };

  // Kick asks for confirmation first (modal rendered below); resolving
  // false here means "not done yet", so no success feedback is shown
  // until confirmKickParticipant actually completes.
  const handleKickParticipant = async (targetId: string): Promise<boolean> => {
    const target =
      rosterParticipants.find((participant) => participant.id === targetId) ??
      ({
        id: targetId,
        displayName: "this participant",
        avatar: targetId,
        role: "member",
        joinedAt: new Date(0).toISOString(),
        canScreenShare: true,
        isMutedByHost: false,
      } as PublicParticipant);
    setPendingKick(target);
    return false;
  };

  const confirmKickParticipant = async () => {
    if (!pendingKick) return;
    const target = pendingKick;
    setPendingKick(null);
    hostActionPending(`Removing ${target.displayName}…`);
    const { ok, error } = await roomApiPost("moderate", {
      action: "kick",
      targetParticipantId: target.id,
    });
    if (!ok) {
      hostActionFailed(error || "The kick did not complete. Refresh the participant list and try again.");
      return;
    }
    setPublicParticipants((previous) => previous.filter((p) => p.id !== target.id));
    hostActionSucceeded(`${target.displayName} was removed from the room.`);
    void sendHostBroadcast("kick", target.id);
    void fetchRoomInfo();
  };

  const handleMuteParticipant = async (targetId: string, muted: boolean): Promise<boolean> => {
    hostActionPending(muted ? "Muting participant…" : "Allowing participant microphone…");
    const { ok, error } = await roomApiPost("moderate", {
      action: "mute",
      targetParticipantId: targetId,
      muted,
    });
    if (!ok) {
      hostActionFailed(error || "Could not update the participant microphone permission.");
      return false;
    }
    setPublicParticipants((previous) =>
      previous.map((p) => (p.id === targetId ? { ...p, isMutedByHost: muted } : p)),
    );
    hostActionSucceeded(muted ? "Participant muted." : "Participant can use their microphone.");
    void sendHostBroadcast("mute", targetId, { muted });
    void fetchRoomInfo();
    return true;
  };

  const handleSetScreenSharePermission = async (targetId: string, allowed: boolean): Promise<boolean> => {
    hostActionPending(
      allowed ? "Allowing screen sharing…" : "Disabling screen sharing…",
    );
    const { ok, error } = await roomApiPost("moderate", {
      action: "toggle_screen_share",
      targetParticipantId: targetId,
      canScreenShare: allowed,
    });
    if (!ok) {
      hostActionFailed(error || "Could not update the participant screen-share permission.");
      return false;
    }
    setPublicParticipants((previous) =>
      previous.map((p) => (p.id === targetId ? { ...p, canScreenShare: allowed } : p)),
    );
    hostActionSucceeded(
      allowed ? "Screen sharing allowed for participant." : "Screen sharing disabled for participant.",
    );
    void sendHostBroadcast("mute", targetId, { canScreenShare: allowed });
    void fetchRoomInfo();
    return true;
  };

  const handleTransferHost = async (targetId: string): Promise<boolean> => {
    const previousSession = session;
    const previousHostId = verifiedHostId;
    hostActionPending("Transferring host privileges…");
    // Optimistic: demote self immediately so controls respond without lag.
    setVerifiedHostId(targetId);
    setSession((previous) => ({ ...previous, role: "member" }));
    transferReconnectRef.current = true;
    const { ok, data, error } = await roomApiPost("moderate", {
      action: "transfer_host",
      targetParticipantId: targetId,
    });
    if (!ok) {
      transferReconnectRef.current = false;
      setVerifiedHostId(previousHostId);
      setSession(previousSession);
      hostActionFailed(error || "Could not transfer host privileges.");
      return false;
    }
    if (typeof data?.livekitToken === "string") livekitTokenRef.current = data.livekitToken;
    if (!data?.requiresReconnect) transferReconnectRef.current = false;
    saveRoomSession({ ...previousSession, role: "member" });
    hostActionSucceeded("Host privileges transferred.");
    void sendHostBroadcast("host_transferred", targetId, { newHostId: targetId });
    void fetchRoomInfo();
    void refreshSession();
    return true;
  };

  const handleEndRoom = async (): Promise<boolean> => {
    hostActionPending("Ending room…");
    endingRoomRef.current = true;
    endedDisconnectDuringEndRef.current = false;
    const { ok, error } = await roomApiPost("end", {});
    endingRoomRef.current = false;
    if (!ok) {
      if (endedDisconnectDuringEndRef.current) {
        // Media room was closed but the end didn't complete: offer a
        // reconnect (which recreates it) so the host can retry ending.
        setConnectingError(
          "The media room closed, but ending the room didn't finish. Reconnect and try ending it again.",
        );
        setConnectionStage("failed");
      } else {
        hostActionFailed(error || "Could not end the room. Please try again.");
      }
      return false;
    }
    // The server already deleted the LiveKit room, which disconnects
    // everyone (host included) with ROOM_DELETED — peers show the ended
    // screen from that, so no post-end broadcast is needed (or possible:
    // awaiting publishData on the dead room used to strand the host on
    // the connection-error screen). Show the clean ended screen now.
    cleanupKrisp().catch(() => {});
    enterExit("ended", { clearSession: true });
    return true;
  };

  const handleSetPassword = async (password: string | null): Promise<boolean> => {
    // Validate before the optimistic update so a too-short password never
    // briefly shows "Password protected" (server minimum: 4 after trim).
    if (password !== null && password.trim().length < 4) {
      hostActionFailed("Room password must be at least 4 characters.");
      return false;
    }
    const previous = hasRoomPassword;
    setHasRoomPassword(password !== null); // optimistic
    hostActionPending(password !== null ? "Setting room password…" : "Removing room password…");
    const { ok, data, error } = await roomApiPost("password", {
      password: password ?? undefined,
    });
    if (!ok) {
      setHasRoomPassword(previous);
      hostActionFailed(error || "Could not update the room password.");
      return false;
    }
    const nextHasPassword =
      typeof data?.hasPassword === "boolean" ? data.hasPassword : password !== null;
    setHasRoomPassword(nextHasPassword);
    hostActionSucceeded(nextHasPassword ? "Room password set." : "Room password removed.");
    void sendHostBroadcast("password_state", undefined, { hasPassword: nextHasPassword });
    return true;
  };

  // Leave uses a custom confirm modal (rendered below), never native confirm.
  const handleLeaveRoom = () => {
    setIsLeaveConfirmOpen(true);
  };

  const confirmLeaveRoom = () => {
    soundManager.vibrate(20);
    setIsLeaveConfirmOpen(false);
    intentionalDisconnectRef.current = true;
    cleanupKrisp().catch(() => {});
    // Disconnect media first/in parallel; the leave call uses keepalive so
    // navigation cannot cancel it.
    const currentRoom = roomRef.current;
    stopLocalTracks(currentRoom);
    try {
      currentRoom?.disconnect();
    } catch {}
    void fetch(`/api/rooms/${encodedRoomCode}/leave`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        participantId: session.participantId,
        sessionSecret: session.sessionSecret,
      }),
      keepalive: true,
    }).catch(() => {});
    clearRoomSession(roomCode);
    router.push("/");
  };

  const handleCopyInviteLink = async () => {
    const inviteUrl = `${window.location.origin}/join/${encodedRoomCode}`;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(inviteUrl);
      pushToast("success", "Invite link copied.", "invite-copy");
    } catch {
      pushToast("error", `Could not copy the invite link. Copy it manually: ${inviteUrl}`, "invite-copy");
    }
  };

  const liveKitMicrophoneStates: Record<string, boolean> = {};
  for (const participant of [room?.localParticipant, ...remoteParticipants]) {
    if (!participant) continue;
    const publication = participant.getTrackPublication(Track.Source.Microphone);
    liveKitMicrophoneStates[participant.identity] = Boolean(publication && !publication.isMuted);
  }
  if (exitKind) {
    const exitCopy = {
      kicked: {
        title: "You were removed from the room",
        body: "The host removed you from this Adda. Your microphone and camera have been turned off.",
      },
      ended: {
        title: "This Adda has ended",
        body: "The host ended the room for everyone. Your microphone and camera have been turned off.",
      },
      duplicate: {
        title: "Opened in another tab",
        body: "This room was opened in another tab or device with the same session, so this tab was disconnected. Your microphone and camera here have been turned off.",
      },
    }[exitKind];
    return (
      <div className="min-h-[100dvh] bg-black flex flex-col items-center justify-center safe-area-page text-white">
        <div
          className="w-full max-w-md p-6 rounded-2xl bg-[#111111] border border-[#2a2a2a] text-center shadow-2xl"
          role="alertdialog"
          aria-labelledby="exit-title"
          aria-describedby="exit-body"
        >
          <div className="w-12 h-12 rounded-2xl bg-brand/15 text-brand border border-brand/30 flex items-center justify-center mx-auto mb-4">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h2 id="exit-title" className="text-xl font-bold text-white mb-2">
            {exitCopy.title}
          </h2>
          <p id="exit-body" className="text-xs text-gray-400 mb-6">
            {exitCopy.body}
          </p>
          <div className="flex gap-2 justify-center">
            {exitKind === "duplicate" && (
              <button
                onClick={() => {
                  exitKindRef.current = null;
                  intentionalDisconnectRef.current = false;
                  setExitKind(null);
                  setConnectingError(null);
                  void refreshSession().finally(() =>
                    setConnectionRetry((retry) => retry + 1),
                  );
                }}
                className="px-4 py-2 rounded-xl bg-brand text-black text-xs font-bold hover:bg-cyan-300 transition-colors"
              >
                Use this tab instead
              </button>
            )}
            <button
              onClick={() => router.push("/")}
              className="px-4 py-2 rounded-xl bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-300 text-xs font-semibold"
            >
              Back to Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (connectingError) {
    return (
      <div className="min-h-[100dvh] bg-black flex flex-col items-center justify-center safe-area-page text-white">
        <div className="w-full max-w-md p-6 rounded-2xl bg-[#111111] border border-[#2a2a2a] text-center shadow-2xl">
          <div className="w-12 h-12 rounded-2xl bg-rose-500/20 text-rose-400 border border-rose-500/30 flex items-center justify-center mx-auto mb-4">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-bold text-white mb-2">Media Connection Error</h2>
          <p className="text-xs text-gray-400 mb-6">{connectingError}</p>
          <div className="flex gap-2 justify-center">
            <button
              onClick={() => {
                intentionalDisconnectRef.current = false;
                setConnectingError(null);
                setIsReconnecting(false);
                // Fresh token + desired mic/camera restore on the new Room.
                void refreshSession().finally(() =>
                  setConnectionRetry((retry) => retry + 1),
                );
              }}
              className="px-4 py-2 rounded-xl bg-brand text-black text-xs font-bold hover:bg-cyan-300 transition-colors"
            >
              Retry Connection
            </button>
            <button
              onClick={() => router.push("/")}
              className="px-4 py-2 rounded-xl bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-300 text-xs font-semibold"
            >
              Back to Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!connected) {
    const stageLabel = connectionStage === "preparing"
      ? "Preparing your private room"
      : connectionStage === "connecting"
      ? "Establishing secure connection"
      : connectionStage === "reconnecting"
      ? "Reconnecting to your circle"
      : "Joining your circle";
    return (
      <div className="relative min-h-[100dvh] overflow-hidden bg-black flex flex-col items-center justify-center safe-area-page text-white">
        <div className="pointer-events-none absolute -top-32 h-80 w-80 rounded-full bg-brand/10 blur-3xl" />
        <div className="relative flex w-full max-w-sm flex-col items-center gap-5 rounded-3xl border border-brand/20 bg-[#0c0c0c]/90 p-8 shadow-2xl shadow-brand/5">
          <div className="relative grid h-14 w-14 place-items-center">
            <BrandMark size={52} pulse />
            <Loader2 className="absolute -bottom-1 -right-1 h-4 w-4 animate-spin text-brand" aria-hidden="true" />
          </div>
          <div className="text-center"><p className="text-lg font-bold text-white">{stageLabel}</p><p className="mt-1 text-xs text-gray-500">{roomTitle ?? "Loading room…"}</p></div>
          <div className="w-full space-y-2 text-xs">
            {["Preparing your private room", "Establishing secure connection", "Joining your circle"].map((label, index) => {
              const activeIndex = connectionStage === "preparing" ? 0 : connectionStage === "connecting" ? 1 : 2;
              return <div key={label} className={`flex items-center gap-2 ${index <= activeIndex ? "text-brand" : "text-gray-600"}`}><span className={`h-1.5 w-1.5 rounded-full ${index <= activeIndex ? "bg-brand" : "bg-gray-700"}`} />{label}</div>;
            })}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="room-shell relative h-[100dvh] min-h-0 w-full overflow-hidden bg-black text-white flex flex-col select-none">
      {/* Subtle ambient backdrop */}
      <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden select-none" aria-hidden="true">
        <div className="room-ambient-glow room-ambient-glow--cyan absolute top-0 right-1/4 w-[500px] h-[300px] rounded-full blur-[100px]" />
        <div className="room-ambient-glow room-ambient-glow--violet absolute bottom-0 left-1/4 w-[600px] h-[300px] rounded-full blur-[120px]" />
      </div>

      {/* Top Header Bar */}
      <header className="room-header safe-area-header min-h-14 border-b border-[#2a2a2a] bg-black/90 flex items-center justify-between gap-2 backdrop-blur-md z-30 flex-shrink-0">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
          <span className="sm:hidden flex-shrink-0"><BrandLogo size="sm" symbolOnly ariaLabel="Leave room" onClick={(e) => { e.preventDefault(); handleLeaveRoom(); }} /></span>
          <span className="hidden sm:block flex-shrink-0"><BrandLogo size="sm" ariaLabel="Leave room" onClick={(e) => { e.preventDefault(); handleLeaveRoom(); }} /></span>
          <div className="h-4 w-[1px] bg-[#2a2a2a] hidden sm:block" />
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="font-bold text-[13px] sm:text-sm text-white truncate max-w-[104px] min-[400px]:max-w-[150px] sm:max-w-xs"
              aria-label={roomTitle ? `Room title: ${roomTitle}` : "Loading room title"}
            >
              {roomTitle ?? <span className="text-gray-500 animate-pulse">Loading room…</span>}
            </span>
            {isLocked && (
              <span
                className="flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-[10px] text-amber-300 font-semibold flex-shrink-0"
                title="Room is locked to new participants"
              >
                <Lock className="w-3 h-3" />
                <span className="hidden sm:inline">Locked</span>
              </span>
            )}
            {hasRoomPassword && (
              <span
                className="flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-violet-500/15 border border-violet-500/30 text-[10px] text-violet-300 font-semibold flex-shrink-0"
                title="Room is password protected"
              >
                <KeyRound className="w-3 h-3" />
                <span className="hidden sm:inline">Password</span>
              </span>
            )}
            <div
              className="hidden sm:flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[#111111] border border-[#2a2a2a] text-[10px] sm:text-[11px] text-gray-400 font-medium flex-shrink-0"
              aria-label={`${rosterParticipants.length} participants in room`}
              title={
                serverParticipantCount !== null
                  ? `${rosterParticipants.length} in room (server reports ${serverParticipantCount})`
                  : `${rosterParticipants.length} in room`
              }
            >
              <Users className="w-3 h-3 text-brand" />
              <span>{rosterParticipants.length}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
          {isReconnecting && (
            <div className="hidden sm:flex items-center gap-1.5 px-2 py-1 rounded-full bg-amber-500/20 border border-amber-500/30 text-amber-300 text-[10px] sm:text-[11px] font-semibold animate-pulse">
              <RefreshCw className="w-3 h-3 animate-spin" />
              <span className="hidden sm:inline">Reconnecting...</span>
            </div>
          )}
          <button
            onClick={() => setMobileDrawer("participants")}
            className="lg:hidden relative min-w-10 min-h-10 w-10 h-10 rounded-xl border border-[#2a2a2a] bg-[#111] text-gray-300 grid place-items-center hover:bg-[#1a1a1a] transition-colors"
            aria-label={`Open participants, ${rosterParticipants.length} in room`}
            title="Participants"
          >
            <Users className="w-4 h-4" />
            <span className="sm:hidden absolute -top-1 -right-1 min-w-4 h-4 px-0.5 rounded-full bg-brand text-black text-[9px] font-bold grid place-items-center">
              {rosterParticipants.length}
            </span>
          </button>
          <button
            onClick={() => setMobileDrawer("queue")}
            className="lg:hidden relative min-w-10 min-h-10 w-10 h-10 rounded-xl border border-[#2a2a2a] bg-[#111] text-gray-300 grid place-items-center hover:bg-[#1a1a1a] transition-colors"
            aria-label={`Open media queue, ${mediaQueue.queue.length} items`}
            title="Media queue"
          >
            <ListVideo className="w-4 h-4" />
            {mediaQueue.queue.length > 0 && (
              <span className="absolute -top-1 -right-1 min-w-4 h-4 px-0.5 rounded-full bg-violet-500 text-white text-[9px] font-bold grid place-items-center">
                {mediaQueue.queue.length}
              </span>
            )}
          </button>
          {isHost && (
            <button
              onClick={() => { setHostActionError(null); setIsHostControlsOpen(true); }}
              className="lg:hidden min-w-10 min-h-10 w-10 h-10 rounded-xl border border-brand/30 bg-brand/10 text-brand grid place-items-center hover:bg-brand/20 transition-colors"
              aria-label="Open host controls"
              title="Host controls"
            >
              <Crown className="w-4 h-4" />
            </button>
          )}
          <span className="hidden sm:block"><ThemeToggle /></span>
          <button
            onClick={() => void handleCopyInviteLink()}
            className="hidden sm:grid min-w-10 min-h-10 w-10 h-10 rounded-xl border border-[#2a2a2a] bg-[#111] text-gray-300 place-items-center hover:bg-[#1a1a1a] transition-colors"
            aria-label="Copy invite link"
            title="Copy invite link"
          >
            <Link2 className="w-4 h-4" />
          </button>
          <button
            onClick={() => {
              setIsNetworkPanelOpen((open) => !open);
              setIsDevicePanelOpen(false);
            }}
            className="hidden sm:grid min-w-10 min-h-10 w-10 h-10 rounded-xl border border-[#2a2a2a] bg-[#111] text-gray-300 place-items-center hover:bg-[#1a1a1a] transition-colors"
            aria-label="Show network stats"
            aria-expanded={isNetworkPanelOpen}
            title="Network stats"
          >
            <Wifi className="w-4 h-4" />
          </button>
          <button
            onClick={() => {
              setIsDevicePanelOpen((open) => !open);
              setIsNetworkPanelOpen(false);
              void deviceList.refreshDevices();
            }}
            className="hidden sm:grid min-w-10 min-h-10 w-10 h-10 rounded-xl border border-[#2a2a2a] bg-[#111] text-gray-300 place-items-center hover:bg-[#1a1a1a] transition-colors"
            aria-label="Choose camera, microphone and speaker"
            aria-expanded={isDevicePanelOpen}
            title="Devices"
          >
            <Settings2 className="w-4 h-4" />
          </button>
          <div className="relative sm:hidden">
            <button
              onClick={() => setIsHeaderMenuOpen((open) => !open)}
              className="min-w-10 min-h-10 w-10 h-10 rounded-xl border border-[#2a2a2a] bg-[#111] text-gray-300 grid place-items-center hover:bg-[#1a1a1a] transition-colors"
              aria-label="More room options"
              aria-haspopup="menu"
              aria-expanded={isHeaderMenuOpen}
              title="More options"
            >
              <MoreHorizontal className="w-5 h-5" />
            </button>
            {isHeaderMenuOpen && (
              <>
                <button
                  type="button"
                  aria-label="Close menu"
                  className="fixed inset-0 z-40 cursor-default"
                  onClick={() => setIsHeaderMenuOpen(false)}
                />
                <div
                  role="menu"
                  aria-label="Room options"
                  className="popover-in absolute right-0 top-[calc(100%+8px)] z-50 w-56 rounded-2xl border border-[#2a2a2a] bg-[#111111] p-1.5 shadow-2xl"
                >
                  <button
                    role="menuitem"
                    onClick={() => { setIsHeaderMenuOpen(false); void handleCopyInviteLink(); }}
                    className="flex w-full items-center gap-3 rounded-xl px-3 min-h-11 text-left text-sm text-gray-200 hover:bg-[#1c1c1c] transition-colors"
                  >
                    <Link2 className="w-4 h-4 text-brand" /> Copy invite link
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => { setIsHeaderMenuOpen(false); setIsNetworkPanelOpen((open) => !open); setIsDevicePanelOpen(false); }}
                    className="flex w-full items-center gap-3 rounded-xl px-3 min-h-11 text-left text-sm text-gray-200 hover:bg-[#1c1c1c] transition-colors"
                  >
                    <Wifi className="w-4 h-4 text-brand" /> Network stats
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => { setIsHeaderMenuOpen(false); setIsDevicePanelOpen((open) => !open); setIsNetworkPanelOpen(false); void deviceList.refreshDevices(); }}
                    className="flex w-full items-center gap-3 rounded-xl px-3 min-h-11 text-left text-sm text-gray-200 hover:bg-[#1c1c1c] transition-colors"
                  >
                    <Settings2 className="w-4 h-4 text-brand" /> Camera, mic &amp; speaker
                  </button>
                  <div className="flex items-center justify-between gap-3 rounded-xl px-3 min-h-11 text-sm text-gray-200">
                    <span>White / Dark mode</span>
                    <ThemeToggle />
                  </div>
                </div>
              </>
            )}
          </div>
          <button
            onClick={() => setIsInviteOpen(true)}
            className="flex items-center justify-center gap-1.5 w-10 sm:w-auto px-0 sm:px-3 py-1.5 rounded-xl bg-brand/10 hover:bg-brand/20 border border-brand/30 text-brand text-xs font-semibold transition-colors min-h-10"
            aria-label="Open invite options"
            title="Invite"
          >
            <UserPlus className="w-4 h-4 sm:hidden" />
            <span className="hidden sm:inline">Invite</span>
          </button>
        </div>
      </header>

      {/* iOS Safari / Android audio unlock banner */}
      {!canPlayAudio &&
        remoteParticipants.some(
          (participant) =>
            participant.getTrackPublication(Track.Source.Microphone)?.track ||
            participant.getTrackPublication(Track.Source.ScreenShareAudio)?.track,
        ) && (
        <button
          className="bg-brand/10 border-b border-brand/30 px-4 py-2.5 flex items-center justify-between text-xs text-brand z-30 animate-in fade-in cursor-pointer"
          onClick={startAudio}
          type="button"
          aria-label="Tap to enable incoming room audio"
        >
          <div className="flex items-center gap-2">
            <Volume2 className="w-4 h-4 flex-shrink-0" />
            <span>
              <strong>Tap to enable audio</strong> — your browser blocked autoplay. Tap here to hear other participants.
            </span>
          </div>
        </button>
      )}

      {/* Mic permission error banner */}
      {micError && (
        <div key={micError.nonce} className="bg-rose-500/10 border-b border-rose-500/30 px-4 py-2 flex items-center justify-between text-xs text-rose-300 z-30 animate-in fade-in" role="alert">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>{micError.text}</span>
          </div>
          <button
            onClick={() => setMicError(null)}
            className="p-1 rounded hover:bg-rose-500/20 ml-2 flex-shrink-0"
            aria-label="Dismiss microphone error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Camera error banner */}
      {cameraError && (
        <div key={cameraError.nonce} className="bg-rose-500/10 border-b border-rose-500/30 px-4 py-2 flex items-center justify-between text-xs text-rose-300 z-30 animate-in fade-in" role="alert">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>{cameraError.text}</span>
          </div>
          <button
            onClick={() => setCameraError(null)}
            className="p-1 rounded hover:bg-rose-500/20 ml-2 flex-shrink-0"
            aria-label="Dismiss camera error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <UsageWarningBanner
        roomCreatedAtMs={roomCreatedAtMs}
        participantCount={rosterParticipants.length}
      />

      {/* Network stats panel */}
      {isNetworkPanelOpen && (
        <section
          className="border-b border-[#2a2a2a] bg-[#0b0b0b]/95 px-4 py-3 z-30"
          aria-label="Network statistics"
        >
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-xs font-bold uppercase tracking-wider text-gray-300">
              Network stats
            </h2>
            <button
              onClick={() => setIsNetworkPanelOpen(false)}
              className="p-1 rounded hover:bg-[#1a1a1a] text-gray-400"
              aria-label="Close network stats"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px] text-gray-300">
              <thead>
                <tr className="text-gray-500">
                  <th className="py-1 pr-3 font-semibold">Participant</th>
                  <th className="py-1 pr-3 font-semibold">RTT</th>
                  <th className="py-1 pr-3 font-semibold">Packet loss</th>
                  <th className="py-1 pr-3 font-semibold">Jitter</th>
                  <th className="py-1 pr-3 font-semibold">Bitrate</th>
                  <th className="py-1 pr-3 font-semibold">Resolution</th>
                  <th className="py-1 font-semibold">FPS</th>
                </tr>
              </thead>
              <tbody>
                {rosterParticipants.map((participant) => {
                  const metric = networkMetrics[participant.id];
                  return (
                    <tr key={participant.id} className="border-t border-[#1c1c1c]">
                      <td className="py-1.5 pr-3 font-semibold text-white">
                        {participant.displayName}
                        {participant.id === session.participantId ? " (you)" : ""}
                      </td>
                      <td className="py-1.5 pr-3">{formatStat(metric?.rttMs, "ms")}</td>
                      <td className="py-1.5 pr-3">{formatStat(metric?.packetLossPercent, "%")}</td>
                      <td className="py-1.5 pr-3">{formatStat(metric?.jitterMs, "ms")}</td>
                      <td className="py-1.5 pr-3">{formatStat(metric?.bitrateKbps, "kbps")}</td>
                      <td className="py-1.5 pr-3">{metric?.resolution ?? "—"}</td>
                      <td className="py-1.5">{formatStat(metric?.fps, "fps")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {shareAudioDiag && isScreenSharing && (
            <p className="mt-1 text-[11px] text-gray-300">{shareAudioDiag}</p>
          )}
          {viewerShareAudio && (
            <p className="mt-1 text-[11px] text-gray-300">{viewerShareAudio}</p>
          )}
          <p className="mt-1 text-[10px] text-gray-600">
            Measured to the LiveKit server; “—” means not available yet.
          </p>
        </section>
      )}

      {/* Device picker panel */}
      {isDevicePanelOpen && (
        <section
          className="border-b border-[#2a2a2a] bg-[#0b0b0b]/95 px-4 py-3 z-30"
          aria-label="Device settings"
        >
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-xs font-bold uppercase tracking-wider text-gray-300">Devices</h2>
            <button
              onClick={() => setIsDevicePanelOpen(false)}
              className="p-1 rounded hover:bg-[#1a1a1a] text-gray-400"
              aria-label="Close device settings"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-[11px] font-semibold text-gray-400">
              Microphone
              <select
                value={selectedMicId}
                onChange={(event) => void handleSelectMicrophone(event.target.value)}
                className="mt-1 w-full rounded-lg border border-[#333] bg-[#151515] px-2.5 py-2 text-xs text-white outline-none focus:border-brand"
                aria-label="Select microphone"
              >
                <option value="">Default microphone</option>
                {deviceList.microphones.map((device, index) => (
                  <option key={device.deviceId || index} value={device.deviceId}>
                    {device.label || `Microphone ${index + 1}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[11px] font-semibold text-gray-400">
              Camera
              <select
                value={selectedCameraId}
                onChange={(event) => void handleSelectCamera(event.target.value)}
                className="mt-1 w-full rounded-lg border border-[#333] bg-[#151515] px-2.5 py-2 text-xs text-white outline-none focus:border-brand"
                aria-label="Select camera"
              >
                <option value="">Default camera</option>
                {deviceList.cameras.map((device, index) => (
                  <option key={device.deviceId || index} value={device.deviceId}>
                    {device.label || `Camera ${index + 1}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[11px] font-semibold text-gray-400">
              Speaker
              <select
                value={selectedSpeakerId}
                onChange={(event) => void handleSelectSpeaker(event.target.value)}
                disabled={!deviceList.speakerSelectionSupported}
                className="mt-1 w-full rounded-lg border border-[#333] bg-[#151515] px-2.5 py-2 text-xs text-white outline-none focus:border-brand disabled:opacity-50"
                aria-label="Select speaker"
              >
                <option value="">Default speaker</option>
                {deviceList.speakers.map((device, index) => (
                  <option key={device.deviceId || index} value={device.deviceId}>
                    {device.label || `Speaker ${index + 1}`}
                  </option>
                ))}
              </select>
              {!deviceList.speakerSelectionSupported && (
                <span className="mt-1 block font-normal text-gray-600">
                  Speaker selection is not supported in this browser.
                </span>
              )}
            </label>
          </div>
          {isScreenShareSupported() && (
            <div className="mt-3 max-w-lg">
              <label className="block text-[11px] font-semibold text-gray-400">
                Screen audio input
                <select
                  value={shareAudioInputId}
                  onChange={(event) => setShareAudioInputId(event.target.value)}
                  disabled={isScreenSharing && hasLocalScreenAudio}
                  aria-label="Screen audio input"
                  className="mt-1 w-full rounded-lg border border-[#333] bg-[#151515] px-2.5 py-2 text-xs text-white outline-none focus:border-brand disabled:opacity-50"
                >
                  <option value="">Browser picker</option>
                  {shareAudioInputId && !playbackInput && <option value={shareAudioInputId}>Playback input unavailable</option>}
                  {playbackInputs.map((device) => (
                    <option key={device.deviceId} value={device.deviceId}>{device.label}</option>
                  ))}
                </select>
              </label>
              <p className="mt-1 text-[11px] text-gray-400">
                To share PC audio through a playback input, route the media player to it and use a separate output for room voices.
              </p>
              <button
                type="button"
                onClick={() => void allowPlaybackInputSelection()}
                className="mt-1 text-xs font-semibold text-brand"
              >
                List playback inputs
              </button>
              {isScreenSharing && !hasLocalScreenAudio && playbackInput && (
                <button
                  type="button"
                  onClick={() => void handleAddScreenAudio()}
                  className="mt-2 block rounded-lg border border-brand/40 px-3 py-2 text-xs font-semibold text-brand"
                >
                  Share playback audio
                </button>
              )}
            </div>
          )}
          <button
            onClick={() => setIsOverlaySettingsOpen(true)}
            className="mt-3 rounded-lg border border-[#333] bg-[#151515] px-3 py-2 text-xs font-semibold text-gray-200 hover:border-brand/50"
          >
            Chat overlay settings
          </button>
        </section>
      )}

      {/* Three-panel layout: Left sidebar | Center media | Right chat (desktop) */}
      <div className="flex-1 flex overflow-hidden min-h-0 relative">
        {/* Desktop participant and queue rail */}
        <aside className="room-rail hidden lg:flex w-64 xl:w-72 flex-shrink-0 flex-col bg-[#080808] border-r border-[#222] min-h-0">
          <RoomSidebarLeft participants={rosterParticipants} localParticipantId={session.participantId} speakingParticipantIds={speakingParticipantIds} networkMetrics={networkMetrics} microphoneStates={liveKitMicrophoneStates} className="!w-full !border-r-0 flex-1 min-h-0" />
          <section className="h-[38%] min-h-[190px] border-t border-[#222] flex-shrink-0">
            <MediaQueuePanel queue={mediaQueue.queue} currentIndex={mediaQueue.currentIndex} isPlaying={mediaQueue.isPlaying} isHost={isHost} localParticipantId={session.participantId} onPlayItem={mediaQueue.playItem} onRemoveItem={mediaQueue.removeItem} onOpenAddMedia={() => setIsAddMediaOpen(true)} />
          </section>
        </aside>

        {/* Center — video grid + floating reactions */}
        <main className="room-canvas flex-1 flex flex-col overflow-hidden relative min-w-0 min-h-0 bg-black">
          {mediaQueue.currentItem && ![room?.localParticipant, ...remoteParticipants].some((participant) => participant?.isScreenShareEnabled) ? (
            <>
              <section className="flex-1 min-h-0 p-2 sm:p-3 lg:p-5">
                <MediaStage currentItem={mediaQueue.currentItem} isPlaying={mediaQueue.isPlaying} currentTime={mediaQueue.currentTime} isHost={mediaQueue.canControlCurrentItem} canAddMedia={true} onPlay={mediaQueue.play} onPause={mediaQueue.pause} onSeek={mediaQueue.seek} onEnded={mediaQueue.nextItem} onOpenAddMedia={() => setIsAddMediaOpen(true)} onTimeUpdate={mediaQueue.setCurrentTime} />
              </section>
              <section className="h-28 sm:h-32 flex-shrink-0 border-t border-[#222]">
                <ParticipantGrid localParticipant={room?.localParticipant} remoteParticipants={remoteParticipants} raisedHands={raisedHands} messages={messages} currentParticipantId={session.participantId} onSendMessage={sendMessage} unreadCount={unreadCount} onOpenChat={() => { setIsChatOpen(true); setUnreadCount(0); }} networkMetrics={networkMetrics} onStopScreenShare={handleToggleScreenShare} qualityMode={qualityMode} onChangeQualityMode={handleChangeQualityMode} isMicEnabled={isMicEnabled} onToggleMic={handleToggleMic} onLeaveRoom={handleLeaveRoom} anyoneSpeaking={duckingSpeaking} zoomers={zoomers} onZoomPresence={sendZoomPresence} notificationPermission={notificationPermission} onRequestNotifications={requestNotifications} />
              </section>
            </>
          ) : <ParticipantGrid
            localParticipant={room?.localParticipant}
            remoteParticipants={remoteParticipants}
            raisedHands={raisedHands}
            messages={messages}
            currentParticipantId={session.participantId}
            onSendMessage={sendMessage}
            unreadCount={unreadCount}
            onOpenChat={() => setUnreadCount(0)}
            networkMetrics={networkMetrics}
            onStopScreenShare={() => handleToggleScreenShare()}
            qualityMode={qualityMode}
            onChangeQualityMode={handleChangeQualityMode}
            isMicEnabled={isMicEnabled}
            onToggleMic={handleToggleMic}
            onLeaveRoom={handleLeaveRoom}
            anyoneSpeaking={duckingSpeaking}
            zoomers={zoomers}
            onZoomPresence={sendZoomPresence}
            notificationPermission={notificationPermission}
            onRequestNotifications={requestNotifications}
          />}

          {screenAudioAvailable === true && isScreenSharing && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 max-w-[calc(100%-1.5rem)] rounded-xl border border-brand/30 bg-black/90 px-3 py-2 text-xs text-brand shadow-xl" role="status">
              {shareAudioDiag ?? "Screen audio is being shared. Capture depends on the source and browser; tab audio usually requires “Share tab audio”."}
            </div>
          )}

          {shareAudioPoor && isScreenSharing && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 max-w-[calc(100%-1.5rem)] rounded-xl border border-amber-400/40 bg-black/95 px-3 py-2 text-xs text-amber-100 shadow-xl" role="alert">
              <p>⚠️ {shareAudioDiag ?? "Share sound is mono/low-quality"} — voice processing still on, or this browser cannot capture clean stereo. For crystal-clear movie sound: Chrome/Edge/Brave Entire screen + “Also share system audio”, or the 🎬 Movie stream.</p>
              <div className="mt-1.5 flex gap-2">
                {isHost && <button onClick={() => setIsMovieStreamOpen(true)} className="rounded-lg bg-brand px-2.5 py-1 font-semibold text-black">Open 🎬 Movie stream</button>}
                <button onClick={() => setShareAudioPoor(false)} className="rounded-lg bg-white/10 px-2.5 py-1">Dismiss</button>
              </div>
            </div>
          )}

          {fullscreenFallbackNotice && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 max-w-[calc(100%-1.5rem)] rounded-xl border border-[#333] bg-black/95 px-3 py-2 text-center text-xs text-gray-200 shadow-xl" role="status">
              Fullscreen is unavailable in this browser. Rotate your phone for a wider view, or add AddaRoom to your Home Screen to use its standalone layout.
            </div>
          )}

          {screenAudioAvailable === false && isScreenSharing && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 max-w-[calc(100%-1.5rem)] rounded-xl border border-amber-400/30 bg-black/90 px-3 py-2 text-xs text-amber-100 shadow-xl flex items-start gap-2" role="status">
              <div>
                <p>Video only. Friends cannot hear this screen yet.</p>
                <button
                  type="button"
                  onClick={() => {
                    setIsDevicePanelOpen(true);
                    setIsNetworkPanelOpen(false);
                    void deviceList.refreshDevices();
                  }}
                  className="mt-1 font-semibold underline"
                >
                  Add playback audio
                </button>
              </div>
              <button
                onClick={() => setScreenAudioAvailable(null)}
                className="p-0.5 rounded hover:bg-amber-400/20 flex-shrink-0"
                aria-label="Dismiss screen audio notice"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Floating chat overlay over grid / media stage (screen-share
              stage renders its own overlay). Config is persisted. */}
          {![room?.localParticipant, ...remoteParticipants].some(
            (participant) => participant?.isScreenShareEnabled,
          ) && (
            <div className="pointer-events-none absolute inset-0 z-20">
              <ScreenChatOverlay
                messages={messages}
                currentParticipantId={session.participantId}
                config={overlayConfig}
              />
            </div>
          )}

          {/* Floating Social Reactions */}
          <FloatingReactions reactions={activeReactions} />

          {/* Mobile Drawers (Slide-up bottom sheet for participants, queue & chat) */}
          {mobileDrawer && (
            <div
              className="fixed inset-0 z-50 lg:hidden bg-black/75 backdrop-blur-sm flex items-end animate-in fade-in duration-200"
              role="dialog"
              aria-modal="true"
              aria-label={
                mobileDrawer === "participants"
                  ? "Participants"
                  : mobileDrawer === "queue"
                  ? "Media queue"
                  : "Room chat"
              }
            >
              <button
                className="absolute inset-0 w-full h-full cursor-default"
                aria-label="Close drawer"
                onClick={() => setMobileDrawer(null)}
              />
              <section
                className={`relative z-10 w-full rounded-t-3xl border border-[#292929] border-b-0 bg-[#0b0b0b] flex flex-col overflow-hidden pb-[calc(1rem+env(safe-area-inset-bottom))] safe-area-sheet shadow-2xl ${
                  mobileDrawer === "chat" ? "h-[85dvh]" : "max-h-[80dvh] min-h-[45dvh]"
                }`}
              >
                <div className="h-12 px-4 flex items-center justify-between border-b border-[#222] flex-shrink-0 bg-[#0e0e0e]">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-1 rounded-full bg-zinc-600 mx-auto absolute top-2 left-1/2 -translate-x-1/2" />
                    <h2 className="text-sm font-semibold text-white">
                      {mobileDrawer === "participants"
                        ? `Participants · ${rosterParticipants.length}`
                        : mobileDrawer === "queue"
                        ? `Media Queue · ${mediaQueue.queue.length}`
                        : `Room Chat · ${messages.length}`}
                    </h2>
                  </div>
                  <button
                    onClick={() => setMobileDrawer(null)}
                    className="min-w-10 min-h-10 grid place-items-center rounded-xl text-gray-300 hover:bg-[#1a1a1a]"
                    aria-label="Close drawer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto scrollable-panel">
                  {mobileDrawer === "participants" ? (
                    <RoomSidebarLeft
                      participants={rosterParticipants}
                      localParticipantId={session.participantId}
                      speakingParticipantIds={speakingParticipantIds}
                      networkMetrics={networkMetrics}
                      microphoneStates={liveKitMicrophoneStates}
                      className="!w-full !border-r-0 !overflow-y-auto scrollable-panel"
                    />
                  ) : mobileDrawer === "queue" ? (
                    <MediaQueuePanel
                      queue={mediaQueue.queue}
                      currentIndex={mediaQueue.currentIndex}
                      isPlaying={mediaQueue.isPlaying}
                      isHost={isHost}
                      localParticipantId={session.participantId}
                      onPlayItem={mediaQueue.playItem}
                      onRemoveItem={mediaQueue.removeItem}
                      onOpenAddMedia={() => setIsAddMediaOpen(true)}
                    />
                  ) : (
                    <ChatPanel
                      isOpen={true}
                      isEmbedded={true}
                      onClose={() => setMobileDrawer(null)}
                      messages={messages}
                      currentParticipantId={session.participantId}
                      onSendMessage={sendMessage}
                      messageReactions={messageReactions}
                      onReactToMessage={sendMessageReaction}
                      onSendTyping={sendTyping}
                      typingUsers={typingUsers}
                    />
                  )}
                </div>
              </section>
            </div>
          )}
        </main>

        {/* Right sidebar — chat panel, desktop only, shown when chat open */}
        {isChatOpen && (
          <aside className="hidden lg:flex w-80 xl:w-[22rem] flex-shrink-0 flex-col bg-[#0b0b0b] border-l border-[#222] overflow-hidden">
            <ChatPanel
              isOpen={isChatOpen}
              isEmbedded={true}
              onClose={() => { setIsChatOpen(false); }}
              messages={messages}
              currentParticipantId={session.participantId}
              onSendMessage={sendMessage}
              messageReactions={messageReactions}
              onReactToMessage={sendMessageReaction}
              onSendTyping={sendTyping}
              typingUsers={typingUsers}
            />
          </aside>
        )}
      </div>

      {/* Bottom Media Control Bar */}
      <RoomControlBarWithMicLevel
        track={activeMicTrack}
        isMicEnabled={isMicEnabled}
        isVideoEnabled={isVideoEnabled}
        isScreenSharing={isScreenSharing}
        isHandRaised={isHandRaised}
        isHost={isHost}
        unreadCount={unreadCount}
        isChatOpen={isChatOpen || mobileDrawer === "chat"}
        qualityMode={qualityMode}
        isNoiseEnabled={isNoiseEnabled}
        isBrowserProcessingSupported={isBrowserProcessingSupported}
        isFullscreen={isFullscreen}
        isFullscreenSupported={isFullscreenSupported}
        isMicAllowed={isMicAllowed}
        isScreenShareAllowed={isScreenShareAllowed}
        krispState={krispState}
        isKrispRequested={isKrispRequested}
        isKrispSupported={isKrispSupported}
        onPreloadKrisp={preloadKrisp}
        krispErrorMessage={krispErrorMessage}
        krispPreloadFailed={krispPreloadFailed}
        selectedMicId={selectedMicId}
        onToggleMic={handleToggleMic}
        onToggleVideo={handleToggleVideo}
        onFlipCamera={handleFlipCamera}
        onToggleScreenShare={handleToggleScreenShare}
        onChangeQualityMode={handleChangeQualityMode}
        onSendReaction={sendReaction}
        onToggleHandRaise={handleToggleHandRaise}
        onToggleChat={() => {
          if (typeof window !== "undefined" && window.innerWidth < 1024) {
            setMobileDrawer((prev) => (prev === "chat" ? null : "chat"));
          } else {
            setIsChatOpen((prev) => !prev);
          }
          setUnreadCount(0);
        }}
        onToggleNoise={handleToggleNoiseCancellation}
        onToggleKrisp={handleToggleNoiseCancellation}
        onRetryKrisp={() => { void setKrispEnabled(true); }}
        onSelectMicrophone={handleSelectMicrophone}
        onToggleFullscreen={handleFullscreenAction}
        onOpenInvite={() => setIsInviteOpen(true)}
        onOpenHostControls={() => { setHostActionError(null); setIsHostControlsOpen(true); }}
        onLeaveRoom={handleLeaveRoom}
      />

      <RoomNotificationToast
        notifications={roomNotifications}
        onDismiss={dismissRoomNotification}
        onOpenChat={openChatFromNotification}
      />

      {/* Invite Modal */}
      <InviteModal
        isOpen={isInviteOpen}
        onClose={() => setIsInviteOpen(false)}
        roomCode={roomCode}
        roomTitle={roomTitle ?? "AddaRoom"}
        isLocked={isLocked}
        hasPassword={hasRoomPassword}
      />

      {/* Host Controls Dialog */}
      <HostControlsDialogWithTimer
        roomCreatedAtMs={roomCreatedAtMs}
        isOpen={isHostControlsOpen}
        onClose={() => { setIsHostControlsOpen(false); setHostActionError(null); }}
        roomCode={roomCode}
        roomTitle={roomTitle ?? ""}
        isLocked={isLocked}
        hasPassword={hasRoomPassword}
        participants={rosterParticipants}
        currentParticipantId={session.participantId}
        onUpdateLock={handleUpdateLock}
        onUpdateTitle={handleUpdateTitle}
        onKickParticipant={handleKickParticipant}
        onTransferHost={handleTransferHost}
        onEndRoom={handleEndRoom}
        onSetPassword={handleSetPassword}
        onMuteParticipant={handleMuteParticipant}
        onSetScreenSharePermission={handleSetScreenSharePermission}
        actionError={hostActionError}
        onOpenMovieStream={isHost ? () => setIsMovieStreamOpen(true) : undefined}
      />

      <AddMediaDialog isOpen={isAddMediaOpen} onClose={() => setIsAddMediaOpen(false)} onAddItem={mediaQueue.addItem} localParticipantId={session.participantId} localDisplayName={session.displayName} onOpenMovieStream={isHost ? () => setIsMovieStreamOpen(true) : undefined} />

      {/* Always mounted so the stream key survives closing/reopening. */}
      <MovieStreamDialog
        isOpen={isMovieStreamOpen}
        onClose={() => setIsMovieStreamOpen(false)}
        roomCode={roomCode}
        participantId={session.participantId}
        sessionSecret={session.sessionSecret}
        isMovieInRoom={remoteParticipants.some((participant) => isMovieParticipant(participant))}
        onNotify={(message) => pushToast("success", message, "movie-stream")}
      />

      <ScreenChatOverlaySettings
        isOpen={isOverlaySettingsOpen}
        onClose={() => setIsOverlaySettingsOpen(false)}
        config={overlayConfig}
        onChange={(updates) =>
          setOverlayConfig((previous) => ({ ...previous, ...updates }))
        }
      />

      {/* Leave confirmation (custom modal, not native confirm) */}
      {isLeaveConfirmOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 backdrop-blur-sm safe-area-dialog"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="leave-title"
          aria-describedby="leave-body"
        >
          <div className="w-full max-w-sm rounded-3xl border border-[#2a2a2a] bg-[#111111] p-6 shadow-2xl">
            <h2 id="leave-title" className="text-base font-bold text-white mb-2">
              Leave this room?
            </h2>
            <p id="leave-body" className="text-xs text-gray-400 mb-6">
              Your microphone and camera will turn off. You can rejoin later with the invite
              link while the room is still active.
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => setIsLeaveConfirmOpen(false)}
                className="flex-1 px-4 py-2.5 rounded-xl bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-200 text-xs font-semibold"
              >
                Stay
              </button>
              <button
                onClick={confirmLeaveRoom}
                className="flex-1 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold"
              >
                Leave room
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Kick confirmation */}
      {pendingKick && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 backdrop-blur-sm safe-area-dialog"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="kick-title"
          aria-describedby="kick-body"
        >
          <div className="w-full max-w-sm rounded-3xl border border-[#2a2a2a] bg-[#111111] p-6 shadow-2xl">
            <h2 id="kick-title" className="text-base font-bold text-white mb-2">
              Remove {pendingKick.displayName}?
            </h2>
            <p id="kick-body" className="text-xs text-gray-400 mb-6">
              They will be disconnected immediately and cannot rejoin with their current
              session.
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => setPendingKick(null)}
                className="flex-1 px-4 py-2.5 rounded-xl bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-200 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={() => void confirmKickParticipant()}
                className="flex-1 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold"
              >
                Remove participant
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Action toasts — unmounted entirely when empty so no hidden
          toast node lingers in the DOM after dismissal. */}
      {toasts.length > 0 && (
      <div
        className="pointer-events-none fixed left-1/2 z-[90] flex w-full max-w-sm -translate-x-1/2 flex-col items-center gap-2 px-4" style={{ bottom: "calc(6rem + env(safe-area-inset-bottom, 0px))" }}
        aria-live="polite"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role={toast.kind === "error" ? "alert" : "status"}
            className={`pointer-events-auto flex w-full items-start gap-2 rounded-2xl border px-3.5 py-2.5 text-xs shadow-2xl backdrop-blur-md ${
              toast.kind === "error"
                ? "border-rose-500/40 bg-rose-950/90 text-rose-100"
                : toast.kind === "success"
                  ? "border-brand/40 bg-black/90 text-gray-100"
                  : "border-[#333] bg-black/90 text-gray-100"
            }`}
          >
            {toast.kind === "success" ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 flex-shrink-0 text-brand" />
            ) : (
              <AlertTriangle
                className={`mt-0.5 h-4 w-4 flex-shrink-0 ${
                  toast.kind === "error" ? "text-rose-400" : "text-amber-400"
                }`}
              />
            )}
            <span className="flex-1">{toast.text}</span>
            <button
              onClick={() => dismissToast(toast.id)}
              className="p-0.5 rounded hover:bg-white/10 flex-shrink-0"
              aria-label="Dismiss notification"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
      )}
    </div>
  );
}
