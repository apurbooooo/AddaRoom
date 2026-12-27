"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { computePopoverPosition, type PopoverPosition } from "@/lib/popover-position";
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  Monitor,
  Smile,
  MessageSquare,
  Share2,
  Crown,
  PhoneOff,
  Volume2,
  VolumeX,
  ChevronUp,
  FlipHorizontal,
  Ear,
  EarOff,
  Settings2,
  Maximize2,
  Minimize2,
  Sparkles,
  Check,
  Loader2,
  X,
  MoreHorizontal,
} from "lucide-react";
import { ScreenShareQualityMode } from "@/types";
import { soundManager } from "@/lib/sound-effects";
import { shareQualityOption } from "@/lib/media-constraints";
import { screenShareSupport } from "@/lib/mobile-support";
import { ShareQualityPicker } from "@/components/media/share-quality-picker";
import type { KrispState } from "@/hooks/use-noise-filter";
import { noisePillAction } from "@/lib/krisp";

interface RoomControlBarProps {
  isMicEnabled: boolean;
  isVideoEnabled: boolean;
  isScreenSharing: boolean;
  isHandRaised: boolean;
  isHost: boolean;
  unreadCount: number;
  isChatOpen: boolean;
  qualityMode: ScreenShareQualityMode;
  isNoiseEnabled: boolean;
  isBrowserProcessingSupported: boolean;
  isFullscreen: boolean;
  isFullscreenSupported: boolean;
  isMicAllowed: boolean;
  isScreenShareAllowed: boolean;
  krispState?: KrispState;
  isKrispRequested?: boolean;
  isKrispSupported?: boolean;
  onPreloadKrisp?: () => void;
  krispErrorMessage?: string | null;
  krispPreloadFailed?: boolean;
  micLevel?: number;
  microphoneDevices?: MediaDeviceInfo[];
  selectedMicId?: string;
  onToggleMic: () => void;
  onToggleVideo: () => void;
  onFlipCamera?: () => void;
  onToggleScreenShare: () => void;
  onChangeQualityMode: (mode: ScreenShareQualityMode) => void;
  onSendReaction: (emoji: string) => void;
  onToggleHandRaise: () => void;
  onToggleChat: () => void;
  onToggleNoise: () => void;
  onToggleKrisp?: () => void;
  onRetryKrisp?: () => void;
  onSelectMicrophone?: (deviceId: string) => void;
  onToggleFullscreen: () => void;
  onOpenInvite: () => void;
  onOpenHostControls: () => void;
  onLeaveRoom: () => void;
}


/**
 * Popover rendered in a portal to document.body with fixed positioning
 * anchored above its trigger button. The desktop control bar scrolls
 * horizontally (overflow-x-auto), which also clips vertically, so an
 * absolutely-positioned upward popover inside it is invisible. The portal
 * escapes that clipping; position is clamped to the viewport and the
 * panel scrolls internally when taller than the space above the bar.
 */
function AnchoredPopover({
  anchorRefs,
  onClose,
  align = "start",
  width,
  className,
  role,
  ariaLabel,
  children,
}: {
  anchorRefs: Array<React.RefObject<HTMLElement | null>>;
  onClose: () => void;
  align?: "start" | "center";
  width?: number;
  className?: string;
  role?: string;
  ariaLabel?: string;
  children: React.ReactNode;
}) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<PopoverPosition | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const anchor = anchorRefs
        .map((ref) => ref.current)
        .find((el) => el && el.getBoundingClientRect().width > 0);
      const popover = popoverRef.current;
      if (!anchor || !popover) return;
      const rect = anchor.getBoundingClientRect();
      const desiredWidth = width ?? popover.scrollWidth;
      setPosition(
        computePopoverPosition(rect, desiredWidth, window.innerWidth, window.innerHeight, {
          align,
          // Landscape notch: keep popovers clear of the side inset.
          margin: window.matchMedia("(orientation: landscape) and (pointer: coarse)").matches ? 56 : 8,
        }),
      );
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
    // anchorRefs is a fresh array each render; refs themselves are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [align, width]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (popoverRef.current?.contains(target)) return;
      if (anchorRefs.some((ref) => ref.current?.contains(target))) return;
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose]);

  return createPortal(
    <div
      ref={popoverRef}
      role={role}
      aria-label={ariaLabel}
      className={className}
      style={
        position
          ? {
              position: "fixed",
              left: position.left,
              bottom: position.bottom,
              width: position.width,
              maxHeight: position.maxHeight,
              overflowY: "auto",
              overscrollBehavior: "contain",
              WebkitOverflowScrolling: "touch",
              touchAction: "pan-y",
              zIndex: 60,
            }
          : { position: "fixed", left: 0, bottom: 0, visibility: "hidden", zIndex: 60 }
      }
    >
      {children}
    </div>,
    document.body,
  );
}

export function RoomControlBar({
  isMicEnabled,
  isVideoEnabled,
  isScreenSharing,
  isHandRaised,
  isHost,
  unreadCount,
  isChatOpen,
  qualityMode,
  isNoiseEnabled,
  isBrowserProcessingSupported,
  isFullscreen,
  isFullscreenSupported,
  isMicAllowed,
  isScreenShareAllowed,
  krispState = "off",
  isKrispRequested = false,
  isKrispSupported = true,
  onPreloadKrisp,
  krispErrorMessage = null,
  krispPreloadFailed = false,
  micLevel = 0,
  microphoneDevices = [],
  selectedMicId = "",
  onToggleMic,
  onToggleVideo,
  onFlipCamera,
  onToggleScreenShare,
  onChangeQualityMode,
  onSendReaction,
  onToggleHandRaise,
  onToggleChat,
  onToggleNoise,
  onToggleKrisp,
  onRetryKrisp,
  onSelectMicrophone,
  onToggleFullscreen,
  onOpenInvite,
  onOpenHostControls,
  onLeaveRoom,
}: RoomControlBarProps) {
  const [showReactions, setShowReactions] = useState(false);
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [showAudioSettings, setShowAudioSettings] = useState(false);
  const [showMobileMore, setShowMobileMore] = useState(false);
  const [soundOn, setSoundOn] = useState(soundManager.isEnabled());
  const [soundVolume, setSoundVolume] = useState(soundManager.getVolume());
  const [vibrationOn, setVibrationOn] = useState(soundManager.isVibrationEnabled());
  const [chatSoundOn, setChatSoundOn] = useState(soundManager.isChatEnabled());
  const [participantSoundOn, setParticipantSoundOn] = useState(soundManager.isParticipantEnabled());
  const [microphoneSoundOn, setMicrophoneSoundOn] = useState(soundManager.isMicrophoneEnabled());
  const [remoteMicrophoneSoundOn, setRemoteMicrophoneSoundOn] = useState(soundManager.isRemoteMicrophoneEnabled());
  const [mobileScreenShareWarning, setMobileScreenShareWarning] = useState<string | null>(null);
  // iOS Safari/PWA + Android Chrome have no getDisplayMedia: explain
  // instead of offering a dead Share button / quality picker.
  const [shareSupport] = useState(() => screenShareSupport());
  const audioButtonRef = useRef<HTMLButtonElement | null>(null);
  const qualityButtonRef = useRef<HTMLButtonElement | null>(null);
  const reactionsDesktopRef = useRef<HTMLButtonElement | null>(null);
  const reactionsMobileRef = useRef<HTMLButtonElement | null>(null);

  const reactionsList = ["❤️", "😂", "👏", "😮", "👍", "🔥"];
  // Optimistic Krisp intent: pending/loading already read as ON.
  const krispOn = krispState === "on" || krispState === "pending" || krispState === "loading" || isKrispRequested;
  // Bottom pill: while Krisp is requested (incl. failed) it switches
  // Krisp, never basic NR underneath a Krisp label/error.
  const pillControlsKrisp = noisePillAction(krispState, isKrispRequested) === "krisp";
  const handleNoisePillClick = () => {
    if (pillControlsKrisp) onToggleKrisp?.();
    else onToggleNoise();
  };

  // Opening audio settings = likely Krisp intent: warm the model now so
  // flipping the toggle is instant (also on hover/focus of the buttons).
  useEffect(() => {
    if (showAudioSettings || showMobileMore) onPreloadKrisp?.();
  }, [showAudioSettings, showMobileMore, onPreloadKrisp]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setShowReactions(false);
      setShowQualityMenu(false);
      setShowAudioSettings(false);
      setShowMobileMore(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleToggleSound = () => {
    const next = !soundOn;
    soundManager.setEnabled(next);
    if (next) soundManager.unlock();
    setSoundOn(next);
  };

  const handleToggleVibration = () => {
    const next = !vibrationOn;
    soundManager.setVibrationEnabled(next);
    setVibrationOn(next);
  };

  const handleScreenShareClick = () => {
    if (!isScreenSharing && !shareSupport.supported) {
      setMobileScreenShareWarning(shareSupport.reason);
      setTimeout(() => setMobileScreenShareWarning(null), 8000);
      return;
    }
    onToggleScreenShare();
  };

  return (
    <footer className="room-control-dock safe-area-footer relative bg-black/95 border-t border-[#2a2a2a] py-2.5 sm:py-3 backdrop-blur-md select-none z-30"
      style={{ paddingBottom: "calc(0.625rem + env(safe-area-inset-bottom, 0px))" }}
    >
      {/* Mobile Screen share warning toast */}
      {mobileScreenShareWarning && (
        <div role="alert" className="absolute bottom-full mb-3 left-1/2 -translate-x-1/2 px-4 py-2 rounded-xl bg-amber-500/90 text-black font-semibold text-xs shadow-xl animate-in fade-in duration-200 text-center w-[min(24rem,calc(100vw-2rem))]">
          {mobileScreenShareWarning}
        </div>
      )}

      {/* Floating Reactions Bar */}
      {showReactions && (
      <AnchoredPopover
        anchorRefs={[reactionsDesktopRef, reactionsMobileRef]}
        onClose={() => setShowReactions(false)}
        align="center"
        ariaLabel="Reactions"
        className="flex items-center justify-center gap-1.5 p-1.5 rounded-2xl bg-[#111111] border border-[#2a2a2a] shadow-2xl backdrop-blur-md animate-in slide-in-from-bottom-2 duration-150"
      >
          {reactionsList.map((emoji) => (
            <button
              key={emoji}
              type="button"
              aria-label={`Send reaction ${emoji}`}
              onClick={() => {
                onSendReaction(emoji);
                setShowReactions(false);
              }}
              className="text-xl p-2 hover:bg-[#1a1a1a] rounded-xl transition-transform active:scale-125 min-w-[44px] min-h-[44px] flex items-center justify-center"
            >
              {emoji}
            </button>
          ))}
          <div className="h-6 w-[1px] bg-[#2a2a2a] mx-1" />
          <button
            type="button"
            aria-label={isHandRaised ? "Lower hand" : "Raise hand"}
            aria-pressed={isHandRaised}
            onClick={() => {
              onToggleHandRaise();
              setShowReactions(false);
            }}
            className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1 transition-colors min-h-[44px] ${
              isHandRaised
                ? "bg-violet-400 text-slate-950 font-bold"
                : "bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-200"
            }`}
          >
            ✋ {isHandRaised ? "Lower" : "Raise"}
          </button>
      </AnchoredPopover>
      )}

      {/* Quality preset menu popover */}
      {showQualityMenu && (
        <AnchoredPopover
          anchorRefs={[qualityButtonRef]}
          onClose={() => setShowQualityMenu(false)}
          align="center"
          width={340}
          ariaLabel="Screen share quality"
          className="rounded-2xl bg-[#111111] border border-[#2a2a2a] p-3 shadow-2xl animate-in fade-in duration-150"
        >
          <ShareQualityPicker
            qualityMode={qualityMode}
            isSharing={isScreenSharing}
            onChangeQualityMode={(mode) => {
              onChangeQualityMode(mode);
              setShowQualityMenu(false);
            }}
          />
        </AnchoredPopover>
      )}

      {/* Audio Settings Popover / Panel */}
      {showAudioSettings && (
        <AnchoredPopover
          anchorRefs={[audioButtonRef]}
          onClose={() => setShowAudioSettings(false)}
          width={352}
          role="dialog"
          ariaLabel="Microphone Audio Settings"
          className="rounded-2xl bg-[#111111] border border-[#2a2a2a] p-4 shadow-2xl text-left animate-in fade-in duration-150"
        >
          <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#2a2a2a]">
            <div>
              <p className="text-sm font-bold text-white flex items-center gap-1.5">
                <Settings2 className="w-4 h-4 text-brand" />
                Audio &amp; Noise Controls
              </p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-gray-300">
                Two independent filters for microphone audio.
              </p>
            </div>
            <button
              onClick={() => setShowAudioSettings(false)}
              className="p-1 rounded-lg text-gray-300 hover:text-white hover:bg-[#1a1a1a] transition-colors"
              aria-label="Close audio settings"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="mt-3 space-y-3 text-xs">
            <div className="rounded-xl border border-brand/20 bg-brand/[0.04] p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">Microphone input</span>
                <span className="text-[10px] font-mono text-brand">{isMicEnabled ? `${micLevel}%` : "Muted"}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-[#242424]" aria-label="Live microphone input level">
                <div className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-brand to-violet-500 transition-[width] duration-100" style={{ width: `${isMicEnabled ? micLevel : 0}%` }} />
              </div>
              {microphoneDevices.length > 0 && onSelectMicrophone && (
                <label className="block text-[10px] text-gray-300">
                  Input device
                  <select value={selectedMicId} onChange={(event) => onSelectMicrophone(event.target.value)} className="mt-1 w-full rounded-lg border border-[#333] bg-[#151515] px-2.5 py-2 text-xs text-white outline-none focus:border-brand">
                    <option value="">System default</option>
                    {microphoneDevices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Microphone ${device.deviceId.slice(0, 6)}`}</option>)}
                  </select>
                </label>
              )}
              {!isMicEnabled && <p className="text-[10px] text-gray-300">Turn on your microphone to see live input.</p>}
            </div>
            <div className="rounded-xl border border-[#2a2a2a] bg-black p-3 space-y-2">
              <div className="flex items-center justify-between"><span className="font-semibold text-white">Notification preferences</span><span className="text-[10px] text-gray-300">This device</span></div>
              <label className="flex items-center gap-2 text-[11px] text-gray-300"><input type="checkbox" checked={soundOn} onChange={handleToggleSound} className="accent-brand" /> Master sound</label>
              <label className="flex items-center gap-2 text-[11px] text-gray-300"><input type="checkbox" checked={chatSoundOn} onChange={(event) => { setChatSoundOn(event.target.checked); soundManager.setChatEnabled(event.target.checked); }} className="accent-brand" /> Chat notifications</label>
              <label className="flex items-center gap-2 text-[11px] text-gray-300"><input type="checkbox" checked={participantSoundOn} onChange={(event) => { setParticipantSoundOn(event.target.checked); soundManager.setParticipantEnabled(event.target.checked); }} className="accent-brand" /> Join / leave</label>
              <label className="flex items-center gap-2 text-[11px] text-gray-300"><input type="checkbox" checked={microphoneSoundOn} onChange={(event) => { setMicrophoneSoundOn(event.target.checked); soundManager.setMicrophoneEnabled(event.target.checked); }} className="accent-brand" /> Microphone feedback</label>
              <label className="flex items-center gap-2 text-[11px] text-gray-300"><input type="checkbox" checked={remoteMicrophoneSoundOn} onChange={(event) => { setRemoteMicrophoneSoundOn(event.target.checked); soundManager.setRemoteMicrophoneEnabled(event.target.checked); }} className="accent-brand" /> Remote mic changes</label>
              <label className="block text-[10px] text-gray-300">Volume <input aria-label="Notification sound volume" type="range" min="0" max="1" step="0.05" value={soundVolume} onChange={(event) => { const value = Number(event.target.value); setSoundVolume(value); soundManager.setVolume(value); }} className="mt-1 w-full accent-brand" /></label>
              <label className="flex items-center gap-2 text-[11px] text-gray-300"><input type="checkbox" checked={vibrationOn} onChange={handleToggleVibration} disabled={!soundManager.isVibrationSupported()} className="accent-brand" /> Vibration {soundManager.isVibrationSupported() ? "feedback" : "(unsupported)"}</label>
            </div>
            {/* Setting 1: WebRTC Native Browser Noise Suppression */}
            <div className="p-3 rounded-xl bg-black border border-[#2a2a2a] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {isNoiseEnabled ? <Ear className="w-4 h-4 text-brand" /> : <EarOff className="w-4 h-4 text-gray-300" />}
                  <div>
                    <p className="text-xs font-semibold text-white">Browser Noise Suppression</p>
                    <p className="text-[10px] text-gray-300">WebRTC echo cancellation &amp; AGC</p>
                  </div>
                </div>
                <button
                  onClick={onToggleNoise}
                  disabled={!isBrowserProcessingSupported}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors min-h-[36px] min-w-[54px] ${
                    !isBrowserProcessingSupported
                      ? "bg-zinc-800 text-zinc-300 cursor-not-allowed"
                      : isNoiseEnabled
                      ? "bg-brand text-black hover:bg-cyan-300"
                      : "bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-300 border border-[#333]"
                  }`}
                >
                  {!isBrowserProcessingSupported ? "N/A" : isNoiseEnabled ? "ON" : "OFF"}
                </button>
              </div>
              <p className="text-[11px] text-gray-300 leading-relaxed">
                {isBrowserProcessingSupported
                  ? "Requests native echo cancellation and noise suppression from your browser."
                  : "Browser does not support native audio constraints."}
              </p>
            </div>

            {/* Setting 2: LiveKit Krisp AI Noise Cancellation */}
            <div className="p-3 rounded-xl bg-black border border-[#2a2a2a] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className={`w-4 h-4 ${krispOn ? "text-brand" : "text-gray-300"}`} />
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-semibold text-white">Krisp AI Cancellation</p>
                      <span className="text-[9px] font-bold uppercase px-1 py-0.5 rounded bg-brand/10 text-brand border border-brand/20">
                        LiveKit Cloud
                      </span>
                    </div>
                    <p className="text-[10px] text-gray-300">Deep neural filter for voice isolation</p>
                  </div>
                </div>
                <button
                  onClick={() => onToggleKrisp?.()}
                  disabled={krispState === "unsupported" && !isKrispRequested}
                  aria-pressed={krispOn}
                  title={
                    krispState === "loading"
                      ? "Preparing Krisp AI — tap to cancel"
                      : krispState === "failed"
                        ? "Krisp couldn't start — tap to turn off"
                        : undefined
                  }
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors min-h-[36px] min-w-[54px] flex items-center justify-center gap-1.5 ${
                    krispState === "unsupported"
                      ? "bg-zinc-800 text-zinc-300 cursor-not-allowed"
                      : krispOn
                      ? "bg-brand text-black hover:bg-cyan-300"
                      : krispState === "failed"
                      ? "bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30"
                      : "bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-300 border border-[#333]"
                  }`}
                >
                  {krispState === "loading" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {krispState === "unsupported"
                    ? "N/A"
                    : krispOn
                    ? "ON"
                    : krispState === "failed"
                    ? "Retry"
                    : "OFF"}
                </button>
              </div>

              {/* Krisp Status and Description */}
              <div className="text-[11px] pt-1">
                {krispState === "on" && (
                  <p className="text-emerald-400 font-medium flex items-center gap-1">
                    <Check className="w-3.5 h-3.5 flex-shrink-0" />
                    Krisp AI on — background noise removed.
                  </p>
                )}
                {krispState === "loading" && (
                  <p className="text-amber-300 font-medium flex items-center gap-1">
                    <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                    Preparing Krisp AI…
                  </p>
                )}
                {krispState === "unsupported" && (
                  <p className="text-gray-300 leading-tight">
                    Requires Safari 17.4+ or a modern Chromium/Firefox browser with AudioWorklet and WebAssembly.
                  </p>
                )}
                {krispState === "failed" && (
                  <>
                    <p className="text-rose-400 font-medium leading-tight">
                      {krispErrorMessage || "Model download failed. Basic WebRTC noise reduction is preserved."}
                    </p>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        onClick={() => onRetryKrisp?.()}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold bg-brand text-black hover:bg-cyan-300 transition-colors min-h-[36px]"
                      >
                        Retry
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleKrisp?.()}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-200 border border-[#333] transition-colors min-h-[36px]"
                      >
                        Turn off
                      </button>
                    </div>
                  </>
                )}
                {krispState === "pending" && (
                  <p className="text-emerald-400 font-medium flex items-center gap-1">
                    <Check className="w-3.5 h-3.5 flex-shrink-0" />
                    On — will apply when you unmute.
                    {krispPreloadFailed && (
                      <span className="text-gray-300 font-normal">
                        Still preparing in the background — it will retry when you unmute.
                      </span>
                    )}
                  </p>
                )}
                {krispState === "off" && (
                  <p className="text-gray-300 leading-tight">
                    Stronger than browser suppression — removes chatter, fan and keyboard noise. Prepared in the background, so it turns on instantly.
                  </p>
                )}
              </div>
            </div>
          </div>
        </AnchoredPopover>
      )}


      {/* Desktop Bar (sm: and up) */}
      <div className="hidden sm:flex max-w-6xl mx-auto items-center justify-between gap-2 lg:gap-4 min-w-0 overflow-x-auto pb-0.5">
        {/* Left Side: Room Extras (Invite, Host Controls, Sound, Noise) */}
        <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
          <button
            onClick={onOpenInvite}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#111111] hover:bg-[#1a1a1a] border border-[#2a2a2a] text-gray-200 text-xs font-semibold transition-colors min-h-[44px]"
            title="Invite Friends"
            aria-label="Invite friends"
          >
            <Share2 className="w-4 h-4 text-brand" />
            <span className="hidden lg:inline">Invite</span>
          </button>

          {isHost && (
            <button
              onClick={onOpenHostControls}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-violet-500/10 hover:bg-violet-500/15 border border-violet-400/25 text-violet-200 text-xs font-semibold transition-colors min-h-[44px]"
              title="Host Controls"
              aria-label="Open host controls"
            >
              <Crown className="w-4 h-4 text-violet-300" />
              <span className="hidden lg:inline">Host</span>
            </button>
          )}

          <button
            onClick={handleToggleSound}
            className="p-2 rounded-xl text-gray-300 hover:text-white hover:bg-[#1a1a1a] transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"
            title={soundOn ? "Mute Sound Effects" : "Enable Sound Effects"}
            aria-label={soundOn ? "Mute sound effects" : "Enable sound effects"}
            aria-pressed={soundOn}
          >
            {soundOn ? <Volume2 className="w-4 h-4 text-gray-300" /> : <VolumeX className="w-4 h-4 text-gray-300" />}
          </button>

        </div>

        {/* Center: Primary Media Controls */}
        <div className="relative flex-1 min-w-0 flex items-center justify-center gap-2.5">
          {/* Audio settings button with indicator when Krisp is ON */}
          <div className="relative flex-shrink-0">
            <button
              ref={audioButtonRef}
              onClick={() => setShowAudioSettings((prev) => !prev)}
              onMouseEnter={() => onPreloadKrisp?.()}
              onFocus={() => onPreloadKrisp?.()}
              className="relative flex items-center gap-1.5 px-2.5 py-3 rounded-2xl bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-200 border border-[#2a2a2a] shadow-md transition-colors min-w-[48px] min-h-[48px] flex-shrink-0"
              title="Microphone and Audio Settings"
              aria-label="Microphone and Audio Settings"
              aria-expanded={showAudioSettings}
            >
              <Settings2 className="w-5 h-5 text-brand" />
              <span className="hidden lg:inline text-xs font-semibold">Audio</span>
              {krispOn && (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-brand ring-2 ring-black" />
              )}
            </button>
          </div>

          {/* Noise Reduction Quick Toggle Button */}
          <button
            onClick={handleNoisePillClick}
            onMouseEnter={() => onPreloadKrisp?.()}
            onFocus={() => onPreloadKrisp?.()}
            aria-pressed={pillControlsKrisp ? krispOn : isNoiseEnabled}
            className={`flex items-center gap-1.5 px-2.5 py-3 rounded-2xl transition-colors min-w-[48px] min-h-[48px] flex-shrink-0 ${
              pillControlsKrisp
                ? krispState === "failed"
                  ? "bg-rose-500/15 text-rose-300 border border-rose-500/40 hover:bg-rose-500/25"
                  : "bg-brand/20 text-brand border border-brand/50 hover:bg-brand/30"
                : isNoiseEnabled
                ? "bg-brand/15 text-brand border border-brand/40 hover:bg-brand/25"
                : "bg-[#1a1a1a] text-gray-300 border border-[#2a2a2a] hover:text-gray-300 hover:bg-[#2a2a2a]"
            }`}
            title={
              pillControlsKrisp
                ? krispState === "failed"
                  ? "Krisp AI couldn't start — tap to turn Krisp off"
                  : krispState === "pending"
                    ? "Krisp AI on — applies when you unmute. Tap to turn Krisp off"
                    : "Krisp AI noise cancellation on — tap to turn Krisp off"
                : isNoiseEnabled
                ? "Basic browser noise reduction On — tap to turn off"
                : "Noise reduction Off — tap to turn on"
            }
            aria-label={
              pillControlsKrisp
                ? krispState === "failed"
                  ? "Krisp AI couldn't start, tap to turn Krisp off"
                  : "Krisp AI noise cancellation on, tap to turn Krisp off"
                : isNoiseEnabled
                ? "Noise Reduction On"
                : "Noise Reduction Off"
            }
          >
            {pillControlsKrisp ? (
              <Sparkles className={`w-5 h-5 ${krispState === "failed" ? "text-rose-300" : "text-brand"}`} />
            ) : isNoiseEnabled ? (
              <Ear className="w-5 h-5" />
            ) : (
              <EarOff className="w-5 h-5" />
            )}
            <span className="hidden lg:inline text-xs font-semibold whitespace-nowrap">
              {pillControlsKrisp
                ? krispState === "failed"
                  ? "Krisp error"
                  : "Krisp ON"
                : isNoiseEnabled
                  ? "NR On"
                  : "NR Off"}
            </span>
          </button>

          {/* Mic */}
          <button
            onClick={onToggleMic}
            disabled={!isMicAllowed && !isMicEnabled}
            className={`p-3 rounded-2xl transition-all shadow-md min-w-[48px] min-h-[48px] flex items-center justify-center flex-shrink-0 ${
              isMicEnabled
                ? "bg-[#1a1a1a] hover:bg-[#2a2a2a] text-white border border-[#2a2a2a]"
                : "bg-rose-600 hover:bg-rose-500 text-white"
            }`}
            title={!isMicAllowed ? "The host has muted your microphone" : isMicEnabled ? "Mute Microphone" : "Unmute Microphone"}
            aria-label={!isMicAllowed ? "Microphone muted by host" : isMicEnabled ? "Mute microphone" : "Unmute microphone"}
          >
            {isMicEnabled ? <Mic className="w-5 h-5" /> : <MicOff className="w-5 h-5" />}
          </button>

          {/* Camera */}
          <div className="relative flex items-center flex-shrink-0">
            <button
              onClick={onToggleVideo}
              className={`p-3 transition-all shadow-md min-w-[48px] min-h-[48px] flex items-center justify-center ${
                onFlipCamera && isVideoEnabled
                  ? "rounded-l-2xl"
                  : "rounded-2xl"
              } ${
                isVideoEnabled
                  ? "bg-[#1a1a1a] hover:bg-[#2a2a2a] text-white border border-[#2a2a2a]"
                  : "bg-rose-600 hover:bg-rose-500 text-white"
              }`}
              title={isVideoEnabled ? "Turn off Camera" : "Turn on Camera"}
              aria-label={isVideoEnabled ? "Turn off camera" : "Turn on camera"}
              aria-pressed={isVideoEnabled}
            >
              {isVideoEnabled ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
            </button>
            {/* Flip camera button — only shown on mobile when video is on */}
            {onFlipCamera && isVideoEnabled && (
              <button
                onClick={onFlipCamera}
                className="px-2 py-3 rounded-r-2xl border-l border-[#2a2a2a] shadow-md bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-200 min-h-[48px] min-w-[36px] flex items-center justify-center"
                title="Flip Camera"
                aria-label="Flip camera"
              >
                <FlipHorizontal className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Screen Share with Quality picker */}
          <div className="relative flex items-center flex-shrink-0">
            <button
              onClick={handleScreenShareClick}
              disabled={!isScreenShareAllowed && !isScreenSharing}
              className={`p-3 ${shareSupport.supported ? "rounded-l-2xl" : "rounded-2xl opacity-60"} transition-all shadow-md min-w-[48px] min-h-[48px] flex items-center justify-center ${
                isScreenSharing
                  ? "bg-brand hover:bg-cyan-300 text-black"
                  : "bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-200 border border-[#2a2a2a]"
              }`}
              title={!shareSupport.supported && !isScreenSharing ? "Screen sharing unavailable in this browser" : !isScreenShareAllowed ? "The host has disabled screen sharing" : isScreenSharing ? "Stop Screen Share" : "Share Screen"}
              aria-label={!isScreenShareAllowed ? "Screen sharing disabled by host" : isScreenSharing ? "Stop screen share" : "Share screen"}
            >
              <Monitor className="w-5 h-5" />
            </button>
            {shareSupport.supported && (
            <button
              ref={qualityButtonRef}
              onClick={() => setShowQualityMenu((prev) => !prev)}
              className={`px-1.5 py-3 rounded-r-2xl border-l border-[#2a2a2a] shadow-md min-h-[48px] flex items-center justify-center ${
                isScreenSharing
                  ? "bg-cyan-200 hover:bg-cyan-100 text-slate-950"
                  : "bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-300"
              }`}
              title={`Share quality: ${shareQualityOption(qualityMode).name} ${shareQualityOption(qualityMode).spec}`}
              aria-label={`Screen share quality settings, currently ${shareQualityOption(qualityMode).name} ${shareQualityOption(qualityMode).spec}`}
              aria-expanded={showQualityMenu}
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
            )}
          </div>

          {/* Reactions Toggle */}
          <button
            ref={reactionsDesktopRef}
            onClick={() => setShowReactions((prev) => !prev)}
            className="p-3 rounded-2xl bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-200 border border-[#2a2a2a] shadow-md transition-colors min-w-[48px] min-h-[48px] flex items-center justify-center flex-shrink-0"
            title="Send Reaction"
            aria-label="Send reaction or raise hand"
            aria-expanded={showReactions}
          >
            <Smile className="w-5 h-5 text-violet-300" />
          </button>
        </div>

        {/* Right Side: Chat, Fullscreen & Leave */}
        <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
          {/* Fullscreen Toggle */}
          <button
            onClick={onToggleFullscreen}
            className="p-2 rounded-xl text-gray-300 hover:text-white hover:bg-[#1a1a1a] transition-colors min-w-[48px] min-h-[48px] flex items-center justify-center"
            title={isFullscreenSupported ? isFullscreen ? "Exit Fullscreen" : "Enter Fullscreen" : "Fullscreen is not supported here; rotate the device or use AddaRoom in standalone mode"}
            aria-label={isFullscreenSupported ? isFullscreen ? "Exit fullscreen" : "Enter fullscreen" : "Fullscreen unavailable. Rotate your device for a wider view."}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          {/* Chat Drawer Toggle */}
          <button
            onClick={onToggleChat}
            aria-label={isChatOpen ? "Close room chat" : unreadCount > 0 ? `Open room chat, ${unreadCount} unread messages` : "Open room chat"}
            className={`relative p-3 rounded-2xl transition-colors shadow-md min-w-[48px] min-h-[48px] flex items-center justify-center ${
              isChatOpen
                ? "bg-brand text-black"
                : "bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-200 border border-[#2a2a2a]"
            }`}
            title="Chat Panel"
          >
            <MessageSquare className="w-5 h-5" />
            {!isChatOpen && unreadCount > 0 && (
              <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center animate-pulse">
                {unreadCount > 9 ? "9+" : unreadCount}
              </span>
            )}
          </button>

          {/* Leave Room Button */}
          <button
            onClick={onLeaveRoom}
            aria-label="Leave room"
            className="p-3 rounded-2xl bg-rose-600/20 hover:bg-rose-600 border border-rose-600/40 text-rose-300 hover:text-white transition-all shadow-md group min-w-[48px] min-h-[48px] flex items-center justify-center"
            title="Leave Room"
          >
            <PhoneOff className="w-5 h-5 transition-transform group-hover:scale-110" />
          </button>
        </div>
      </div>

      {/* Mobile Bar (< sm: 320px to 639px) — Exactly 6 touch targets, zero horizontal scrolling */}
      <div className="flex sm:hidden items-center justify-between gap-1 w-full max-w-md mx-auto">
        {/* 1. Mic */}
        <button
          onClick={onToggleMic}
          disabled={!isMicAllowed && !isMicEnabled}
          className={`min-w-11 min-h-11 w-11 h-11 xs:w-12 xs:h-12 rounded-2xl flex items-center justify-center transition-all flex-shrink-0 shadow-md ${
            isMicEnabled
              ? "bg-[#1a1a1a] text-white border border-[#2a2a2a] active:bg-[#252525]"
              : "bg-rose-600 text-white active:bg-rose-700"
          }`}
          title={!isMicAllowed ? "Muted by host" : isMicEnabled ? "Mute" : "Unmute"}
          aria-label={!isMicAllowed ? "Muted by host" : isMicEnabled ? "Mute microphone" : "Unmute microphone"}
        >
          {isMicEnabled ? <Mic className="w-5 h-5" /> : <MicOff className="w-5 h-5" />}
        </button>

        {/* 2. Video (+ quick flip badge when video on) */}
        <div className="relative flex items-center flex-shrink-0">
          <button
            onClick={onToggleVideo}
            className={`min-w-11 min-h-11 w-11 h-11 xs:w-12 xs:h-12 rounded-2xl flex items-center justify-center transition-all shadow-md ${
              isVideoEnabled
                ? "bg-[#1a1a1a] text-white border border-[#2a2a2a] active:bg-[#252525]"
                : "bg-rose-600 text-white active:bg-rose-700"
            }`}
            title={isVideoEnabled ? "Turn off camera" : "Turn on camera"}
            aria-label={isVideoEnabled ? "Turn off camera" : "Turn on camera"}
          >
            {isVideoEnabled ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
          </button>
          {onFlipCamera && isVideoEnabled && (
            <button
              onClick={onFlipCamera}
              className="absolute -top-2 -right-2 w-7 h-7 rounded-full bg-brand text-black flex items-center justify-center shadow-md ring-1 ring-black"
              title="Flip camera"
              aria-label="Flip camera"
            >
              <FlipHorizontal className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* 3. Chat */}
        <button
          onClick={onToggleChat}
          className={`relative min-w-11 min-h-11 w-11 h-11 xs:w-12 xs:h-12 rounded-2xl flex items-center justify-center transition-all flex-shrink-0 shadow-md ${
            isChatOpen
              ? "bg-brand text-black"
              : "bg-[#1a1a1a] text-gray-200 border border-[#2a2a2a] active:bg-[#252525]"
          }`}
          title="Chat"
          aria-label={isChatOpen ? "Close chat" : unreadCount > 0 ? `Chat, ${unreadCount} unread` : "Open chat"}
        >
          <MessageSquare className="w-5 h-5" />
          {!isChatOpen && unreadCount > 0 && (
            <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center animate-pulse">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </button>

        {/* 4. Reactions & Hand */}
        <button
          ref={reactionsMobileRef}
          onClick={() => setShowReactions((prev) => !prev)}
          className={`relative min-w-11 min-h-11 w-11 h-11 xs:w-12 xs:h-12 rounded-2xl flex items-center justify-center transition-colors flex-shrink-0 shadow-md ${
            showReactions
              ? "bg-[#252525] border-brand/50 text-white"
              : "bg-[#1a1a1a] text-gray-200 border border-[#2a2a2a] active:bg-[#252525]"
          }`}
          title="Reactions & Hand Raise"
          aria-label="Send reaction or raise hand"
          aria-expanded={showReactions}
        >
          <Smile className="w-5 h-5 text-violet-300" />
          {isHandRaised && (
            <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-cyan-400 text-slate-950 text-[9px] font-bold flex items-center justify-center">
              ✋
            </span>
          )}
        </button>

        {/* 5. More Options ("...") */}
        <button
          onClick={() => setShowMobileMore(true)}
          className="relative min-w-11 min-h-11 w-11 h-11 xs:w-12 xs:h-12 rounded-2xl bg-[#1a1a1a] text-gray-200 border border-[#2a2a2a] flex items-center justify-center transition-colors flex-shrink-0 shadow-md active:bg-[#252525]"
          title="More room options"
          aria-label="More room options"
        >
          <MoreHorizontal className="w-5 h-5" />
          {(krispOn || isHost) && (
            <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-brand ring-1 ring-black" />
          )}
        </button>

        {/* 6. Leave Room */}
        <button
          onClick={onLeaveRoom}
          className="min-w-11 min-h-11 w-11 h-11 xs:w-12 xs:h-12 rounded-2xl bg-rose-600/25 hover:bg-rose-600 border border-rose-600/40 text-rose-300 hover:text-white flex items-center justify-center transition-all shadow-md flex-shrink-0 active:scale-95"
          title="Leave room"
          aria-label="Leave room"
        >
          <PhoneOff className="w-5 h-5" />
        </button>
      </div>

      {/* Mobile "More Options" Sheet */}
      {showMobileMore && (
        <div
          className="fixed inset-0 z-50 sm:hidden bg-black/75 backdrop-blur-sm flex items-end animate-in fade-in duration-150"
          role="dialog"
          aria-modal="true"
          aria-label="More room options"
        >
          <button
            className="absolute inset-0 w-full h-full cursor-default"
            aria-label="Close options"
            onClick={() => setShowMobileMore(false)}
          />
          <section className="relative z-10 w-full max-h-[85dvh] rounded-t-3xl border border-[#292929] border-b-0 bg-[#0e0e0e] flex flex-col overflow-hidden pb-[calc(1.5rem+env(safe-area-inset-bottom))] safe-area-sheet shadow-2xl">
            {/* Header */}
            <div className="h-14 px-4 flex items-center justify-between border-b border-[#222] flex-shrink-0 bg-[#121212]">
              <div className="flex items-center gap-2">
                <div className="w-8 h-1 rounded-full bg-zinc-600 mx-auto absolute top-2 left-1/2 -translate-x-1/2" />
                <Settings2 className="w-4 h-4 text-brand" />
                <h2 className="text-sm font-bold text-white">Room Actions & Audio</h2>
              </div>
              <button
                onClick={() => setShowMobileMore(false)}
                className="min-w-10 min-h-10 grid place-items-center rounded-xl text-gray-300 hover:text-white hover:bg-[#1a1a1a]"
                aria-label="Close menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Content */}
            <div className="p-4 space-y-4 overflow-y-auto scrollable-panel min-h-0 text-xs">
              {/* Audio & Noise Reduction Section */}
              <div className="space-y-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-300">
                  Audio & Noise Filtering
                </p>

                {/* Krisp AI Tile */}
                <div className="p-3.5 rounded-2xl bg-black border border-[#262626] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-brand/10 text-brand flex items-center justify-center flex-shrink-0 border border-brand/20">
                      <Sparkles className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="font-semibold text-white text-xs">Krisp AI Noise Filter</p>
                        <span className="text-[9px] font-bold uppercase px-1 py-0.5 rounded bg-brand/10 text-brand border border-brand/20">
                          Cloud
                        </span>
                      </div>
                      <p className={`text-[11px] text-gray-300 ${krispState === "failed" || krispState === "unsupported" ? "leading-snug" : "truncate"}`}>
                        {krispState === "on"
                          ? "Background noise removed"
                          : krispState === "pending"
                          ? "On — applies when you unmute"
                          : krispState === "loading"
                          ? "Preparing Krisp AI…"
                          : krispState === "unsupported"
                          ? krispErrorMessage || "Unsupported on this browser — browser noise suppression stays on"
                          : krispState === "failed"
                          ? krispErrorMessage || "Couldn't start — Retry or turn off below"
                          : "Voice isolation & deep noise removal"}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => onToggleKrisp?.()}
                    disabled={krispState === "unsupported" && !isKrispRequested}
                    aria-pressed={krispOn}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all min-h-[38px] min-w-[58px] flex items-center justify-center gap-1.5 ${
                      krispState === "unsupported"
                        ? "bg-zinc-800 text-zinc-300 cursor-not-allowed"
                        : krispOn
                        ? "bg-brand text-black font-extrabold"
                        : krispState === "failed"
                        ? "bg-rose-500/20 text-rose-300 border border-rose-500/40"
                        : "bg-[#1a1a1a] text-gray-300 border border-[#333]"
                    }`}
                  >
                    {krispState === "loading" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {krispOn ? "ON" : "OFF"}
                  </button>
                </div>
                {krispState === "failed" && (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => onRetryKrisp?.()}
                      className="flex-1 px-3 py-2 rounded-xl text-xs font-bold bg-brand text-black min-h-[38px]"
                    >
                      Retry Krisp
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleKrisp?.()}
                      className="flex-1 px-3 py-2 rounded-xl text-xs font-bold bg-[#1a1a1a] text-gray-200 border border-[#333] min-h-[38px]"
                    >
                      Turn off
                    </button>
                  </div>
                )}

                {/* WebRTC Browser Noise Tile */}
                <div className="p-3.5 rounded-2xl bg-black border border-[#262626] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-[#1a1a1a] text-gray-300 flex items-center justify-center flex-shrink-0 border border-[#333]">
                      {isNoiseEnabled ? <Ear className="w-4 h-4 text-brand" /> : <EarOff className="w-4 h-4 text-gray-300" />}
                    </div>
                    <div className="min-w-0">
                      <p className="font-semibold text-white text-xs">Browser Noise Suppression</p>
                      <p className="text-[11px] text-gray-300 truncate">Standard WebRTC echo cancellation</p>
                    </div>
                  </div>
                  <button
                    onClick={onToggleNoise}
                    disabled={!isBrowserProcessingSupported}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all min-h-[38px] min-w-[58px] ${
                      !isBrowserProcessingSupported
                        ? "bg-zinc-800 text-zinc-300 cursor-not-allowed"
                        : isNoiseEnabled
                        ? "bg-brand text-black font-extrabold"
                        : "bg-[#1a1a1a] text-gray-300 border border-[#333]"
                    }`}
                  >
                    {!isBrowserProcessingSupported ? "N/A" : isNoiseEnabled ? "ON" : "OFF"}
                  </button>
                </div>
              </div>

              {/* Screen Share Section */}
              <div className="space-y-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-300">
                  Sharing & Media
                </p>
                <div className="p-3.5 rounded-2xl bg-black border border-[#262626] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-[#1a1a1a] text-gray-300 flex items-center justify-center flex-shrink-0 border border-[#333]">
                      <Monitor className="w-4 h-4 text-brand" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-semibold text-white text-xs">Screen Sharing</p>
                      <p className={`text-[11px] text-gray-300 ${shareSupport.supported ? "truncate" : "leading-snug"}`}>
                        {isScreenSharing
                          ? "Currently sharing"
                          : shareSupport.supported
                            ? "Share screen or browser tab"
                            : shareSupport.reason}
                      </p>
                    </div>
                  </div>
                  {(shareSupport.supported || isScreenSharing) && (
                  <button
                    onClick={() => {
                      setShowMobileMore(false);
                      handleScreenShareClick();
                    }}
                    disabled={!isScreenShareAllowed && !isScreenSharing}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all min-h-[38px] ${
                      isScreenSharing
                        ? "bg-brand text-black font-extrabold"
                        : "bg-[#1a1a1a] text-gray-200 border border-[#333]"
                    }`}
                  >
                    {isScreenSharing ? "Stop" : "Share"}
                  </button>
                  )}
                </div>
              </div>

              {/* Share quality (same picker as desktop; hidden where
                  screen capture itself is unavailable) */}
              {shareSupport.supported && (
              <div className="rounded-2xl border border-[#262626] bg-black p-3">
                <ShareQualityPicker
                  qualityMode={qualityMode}
                  isSharing={isScreenSharing}
                  onChangeQualityMode={onChangeQualityMode}
                />
              </div>
              )}

              {/* Utilities & Controls */}
              <div className="space-y-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-300">
                  Quick Actions
                </p>
                <div className="grid grid-cols-2 gap-2.5">
                  {/* Sound FX */}
                  <button
                    onClick={handleToggleSound}
                    className="p-3 rounded-2xl bg-black border border-[#262626] flex items-center gap-2 text-left hover:bg-[#151515] transition-colors"
                  >
                    {soundOn ? <Volume2 className="w-4 h-4 text-brand" /> : <VolumeX className="w-4 h-4 text-gray-300" />}
                    <div>
                      <p className="text-xs font-semibold text-white">Sounds</p>
                      <p className="text-[10px] text-gray-300">{soundOn ? "Enabled" : "Muted"}</p>
                    </div>
                  </button>

                  {/* Fullscreen */}
                  <button
                    onClick={() => {
                      setShowMobileMore(false);
                      onToggleFullscreen();
                    }}
                    className="p-3 rounded-2xl bg-black border border-[#262626] flex items-center gap-2 text-left hover:bg-[#151515] transition-colors"
                  >
                    {isFullscreen ? <Minimize2 className="w-4 h-4 text-brand" /> : <Maximize2 className="w-4 h-4 text-gray-300" />}
                    <div>
                      <p className="text-xs font-semibold text-white">Fullscreen</p>
                      <p className="text-[10px] text-gray-300">{isFullscreen ? "Active" : "Standard"}</p>
                    </div>
                  </button>

                  {/* Invite Friends */}
                  <button
                    onClick={() => {
                      setShowMobileMore(false);
                      onOpenInvite();
                    }}
                    className="p-3 rounded-2xl bg-black border border-[#262626] flex items-center gap-2 text-left hover:bg-[#151515] transition-colors"
                  >
                    <Share2 className="w-4 h-4 text-brand" />
                    <div>
                      <p className="text-xs font-semibold text-white">Invite</p>
                      <p className="text-[10px] text-gray-300">Share room link</p>
                    </div>
                  </button>

                  {/* Host Controls (if host) */}
                  {isHost && (
                    <button
                      onClick={() => {
                        setShowMobileMore(false);
                        onOpenHostControls();
                      }}
                      className="p-3 rounded-2xl bg-violet-500/10 border border-violet-400/25 flex items-center gap-2 text-left hover:bg-violet-500/15 transition-colors"
                    >
                      <Crown className="w-4 h-4 text-violet-300" />
                      <div>
                        <p className="text-xs font-semibold text-violet-200">Host Menu</p>
                        <p className="text-[10px] text-violet-300/80">Manage room</p>
                      </div>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </section>
        </div>
      )}
    </footer>
  );
}
