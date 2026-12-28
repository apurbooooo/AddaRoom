"use client";

import { ScreenChatOverlay } from "@/components/chat/screen-chat-overlay";
import { OVERLAY_CONFIG_KEY, ScreenChatOverlaySettings, loadOverlayConfig } from "@/components/chat/screen-chat-overlay-settings";
import { ToggleSwitch } from "@/components/ui/switch";
import { ChatMessagePacket, OverlayChatConfig, ScreenShareQualityMode } from "@/types";
import { Participant, Track, TrackPublication } from "livekit-client";
import { Bell, ChevronUp, Maximize2, Mic, MicOff, Minimize2, MessageSquare, Monitor, MonitorUp, PhoneOff, Search, Send, Sliders, Volume2, VolumeX, X } from "lucide-react";
import {
    MESSAGE_DUCK_MS,
    ZOOM_HEARTBEAT_MS,
    clampZoomScale,
    clampZoomTransform,
    duckTargetVolume,
    letterboxedContentSize,
    zoomAtPoint,
    isZoomedIn,
    loadViewingOptions,
    rampVolume,
    saveViewingOptions,
    type ViewingOptions,
    type ZoomerPresence,
} from "@/lib/viewing-options";
import { fullscreenStrategy } from "@/lib/mobile-support";
import { attachRampVolume } from "@/lib/share-audio-output";
import { shareQualityOption, shouldRenderLiveScreenVideo } from "@/lib/media-constraints";
import { ShareQualityPicker } from "./share-quality-picker";
import { useEffect, useRef, useState } from "react";

interface ScreenShareStageProps {
    participant: Participant;
    isLocal: boolean;
    messages: ChatMessagePacket[];
    currentParticipantId: string;
    onSendMessage: (text: string) => void;
    unreadCount: number;
    onOpenChat: () => void;
    onStopSharing?: () => void;
    qualityMode: ScreenShareQualityMode;
    onChangeQualityMode?: (mode: ScreenShareQualityMode) => void;
    /** Names of other participants also sharing; only the first sharer is shown. */
    additionalSharerNames?: string[];
    /** True when the stage is the ffmpeg movie stream, not a screen share. */
    isMovieStream?: boolean;
    /** Minimal fullscreen chrome: mic toggle + leave without exiting. */
    isMicEnabled?: boolean;
    onToggleMic?: () => void;
    onLeaveRoom?: () => void;
    /** Remote human speaking on a live mic — drives voice ducking. */
    anyoneSpeaking?: boolean;
    /** Viewers currently zoomed into this share (shown to the sharer). */
    zoomers?: ZoomerPresence[];
    /** Report local zoom state so the sharer can see it. */
    onZoomPresence?: (isZoomed: boolean, scale: number) => void;
    /** Browser-notification permission state + request (sharer alerts). */
    notificationPermission?: NotificationPermission | "unsupported";
    onRequestNotifications?: () => void;
}

export function ScreenShareStage({
    participant,
    isLocal,
    messages,
    currentParticipantId,
    onSendMessage,
    unreadCount,
    onOpenChat,
    onStopSharing,
    qualityMode,
    onChangeQualityMode,
    additionalSharerNames = [],
    isMovieStream = false,
    isMicEnabled,
    onToggleMic,
    onLeaveRoom,
    anyoneSpeaking = false,
    zoomers = [],
    onZoomPresence,
    notificationPermission = "unsupported",
    onRequestNotifications,
}: ScreenShareStageProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const videoRef = useRef<HTMLVideoElement>(null);
    const audioRef = useRef<HTMLAudioElement>(null);
    // iOS blocks share-audio autoplay until a gesture: show a tap pill
    // instead of silently having no sound until zoom/fullscreen.
    const [needsTapForSound, setNeedsTapForSound] = useState(false);
    const attachStartedAtRef = useRef(0);
    const playShareAudio = () => {
        const audio = audioRef.current;
        const source = audio?.srcObject;
        if (!audio || !(source instanceof MediaStream) || !source.getAudioTracks().length) return;
        // Keep live WebRTC tracks on the native element. Routing them
        // through createMediaElementSource can bypass the selected output
        // or leave the Web Audio graph silent despite incoming packets.
        void audio.play().then(
            () => { if (audioRef.current === audio && audio.srcObject === source) setNeedsTapForSound(false); },
            (error: unknown) => {
                if (audioRef.current === audio && audio.srcObject === source &&
                    (error as DOMException | undefined)?.name !== "AbortError") setNeedsTapForSound(true);
            },
        );
    };

    const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
    // iOS Safari has no element fullscreen for divs: pseudo-fullscreen
    // is a fixed, safe-area-padded stage above every bar instead.
    const [isPseudoFullscreen, setIsPseudoFullscreen] = useState(false);
    const isFullscreen = isNativeFullscreen || isPseudoFullscreen;
    const [actualResolution, setActualResolution] = useState<{ width: number; height: number } | null>(null);
    const [isMuted, setIsMuted] = useState(false);
    const [showOverlaySettings, setShowOverlaySettings] = useState(false);
    const [showOptions, setShowOptions] = useState(false);
    const [viewingOptions, setViewingOptions] = useState<ViewingOptions>(() => loadViewingOptions());
    const [zoom, setZoom] = useState<{ scale: number; x: number; y: number }>({ scale: 1, x: 0, y: 0 });
    const [zoomBadgeVisible, setZoomBadgeVisible] = useState(false);
    const zoomRef = useRef(zoom);
    zoomRef.current = zoom;
    const pointersRef = useRef(new Map<number, { x: number; y: number }>());
    const pinchRef = useRef<{ distance: number; centerX: number; centerY: number } | null>(null);
    const suppressClickRef = useRef(0);
    const panRef = useRef<{ startX: number; startY: number; originX: number; originY: number; moved: boolean } | null>(null);
    const lastTapRef = useRef(0);
    const speechEndedAtRef = useRef<number | null>(null);
    const messageDuckUntilRef = useRef<number | null>(null);
    const seenMessageCountRef = useRef<number | null>(null);
    const [showChat, setShowChat] = useState(false);
    const [showQualityPicker, setShowQualityPicker] = useState(false);
    const [chatText, setChatText] = useState("");
    const [showControls, setShowControls] = useState(true);
    const [isPortrait, setIsPortrait] = useState(false);
    const [fullscreenHint, setFullscreenHint] = useState<string | null>(null);
    const chatEndRef = useRef<HTMLDivElement>(null);
    const hideControlsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const [overlayConfig, setOverlayConfig] = useState<OverlayChatConfig>(() =>
        loadOverlayConfig({
            enabled: true,
            opacity: 0.85,
            position: "mid-right",
            fadeOutSeconds: 8,
            hideOwnMessages: false,
            rightSideMigrated: true,
            midRightMigrated: true,
        }),
    );
    const fullscreenHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const showFullscreenHint = (message: string) => {
        setFullscreenHint(message);
        if (fullscreenHintTimer.current) clearTimeout(fullscreenHintTimer.current);
        fullscreenHintTimer.current = setTimeout(() => setFullscreenHint(null), 6000);
    };
    useEffect(() => () => {
        if (fullscreenHintTimer.current) clearTimeout(fullscreenHintTimer.current);
    }, []);

    // Own screen share is never rendered live: sharing the whole screen
    // would capture this preview and recurse (hall of mirrors), worst in
    // fullscreen. Friends still see the real stream.
    const renderLiveVideo = shouldRenderLiveScreenVideo(isLocal, isMovieStream);

    // Attach screen share video track
    useEffect(() => {
        if (!renderLiveVideo) return;
        let screenTrackPub: TrackPublication | undefined;
        let screenAudioPub: TrackPublication | undefined;

        const attachTrack = () => {
            screenTrackPub = participant.getTrackPublication(Track.Source.ScreenShare);
            if (screenTrackPub && screenTrackPub.track && videoRef.current) {
                if (!screenTrackPub.track.attachedElements.includes(videoRef.current)) screenTrackPub.track.attach(videoRef.current);
            }

            // Check for screen audio
            screenAudioPub = participant.getTrackPublication(Track.Source.ScreenShareAudio);
            if (screenAudioPub?.track && audioRef.current && !isLocal) {
                if (!screenAudioPub.track.attachedElements.includes(audioRef.current)) {
                    screenAudioPub.track.attach(audioRef.current);
                    // Fade in from 0 (ducking interval ramps up) — never
                    // blast the viewer at full volume on attach.
                    audioRef.current.volume = 0;
                    attachStartedAtRef.current = performance.now();
                }
                playShareAudio();
            }
        };

        attachTrack();

        const handleTrackSubscribed = (track: any) => {
            if (track.source === Track.Source.ScreenShare && videoRef.current) {
                if (!track.attachedElements.includes(videoRef.current)) track.attach(videoRef.current);
                screenTrackPub = participant.getTrackPublication(Track.Source.ScreenShare);
            }
            if (track.source === Track.Source.ScreenShareAudio && audioRef.current && !isLocal) {
                if (!track.attachedElements.includes(audioRef.current)) {
                    track.attach(audioRef.current);
                    audioRef.current.volume = 0;
                    attachStartedAtRef.current = performance.now();
                }
                playShareAudio();
                screenAudioPub = participant.getTrackPublication(Track.Source.ScreenShareAudio);
            }
        };

        const handleTrackUnsubscribed = (track: any) => {
            if (track.source === Track.Source.ScreenShare && videoRef.current) track.detach(videoRef.current);
            if (track.source === Track.Source.ScreenShareAudio && audioRef.current) {
                track.detach(audioRef.current);
                setNeedsTapForSound(false);
            }
        };
        const handleTrackPublished = (publication: any) => {
            if (publication?.source === Track.Source.ScreenShare || publication?.source === Track.Source.ScreenShareAudio) attachTrack();
        };
        const handleTrackUnpublished = (publication: any) => {
            if (publication?.source === Track.Source.ScreenShare && videoRef.current) publication.track?.detach(videoRef.current);
            if (publication?.source === Track.Source.ScreenShareAudio && audioRef.current) {
                publication.track?.detach(audioRef.current);
                setNeedsTapForSound(false);
            }
        };

        participant.on("trackSubscribed", handleTrackSubscribed);
        participant.on("trackUnsubscribed", handleTrackUnsubscribed);
        participant.on(isLocal ? "localTrackPublished" : "trackPublished", handleTrackPublished);
        participant.on(isLocal ? "localTrackUnpublished" : "trackUnpublished", handleTrackUnpublished);

        // Periodically check video dimensions; update state only on change.
        const timer = setInterval(() => {
            const video = videoRef.current;
            if (video && video.videoWidth > 0) {
                setActualResolution((prev) =>
                    prev && prev.width === video.videoWidth && prev.height === video.videoHeight
                        ? prev
                        : { width: video.videoWidth, height: video.videoHeight },
                );
            }
        }, 2000);

        return () => {
            participant.off("trackSubscribed", handleTrackSubscribed);
            participant.off("trackUnsubscribed", handleTrackUnsubscribed);
            participant.off(isLocal ? "localTrackPublished" : "trackPublished", handleTrackPublished);
            participant.off(isLocal ? "localTrackUnpublished" : "trackUnpublished", handleTrackUnpublished);
            if (videoRef.current) screenTrackPub?.track?.detach(videoRef.current);
            if (audioRef.current) screenAudioPub?.track?.detach(audioRef.current);
            clearInterval(timer);
        };
    }, [participant, isLocal, renderLiveVideo]);

    const updateViewingOptions = (updates: Partial<ViewingOptions>) => {
        setViewingOptions((prev) => {
            const next = { ...prev, ...updates };
            saveViewingOptions(next);
            return next;
        });
    };

    // Voice ducking hangover tracking.
    const wasSpeakingRef = useRef(false);
    useEffect(() => {
        if (anyoneSpeaking) speechEndedAtRef.current = null;
        else if (wasSpeakingRef.current) speechEndedAtRef.current = Date.now();
        wasSpeakingRef.current = anyoneSpeaking;
    }, [anyoneSpeaking]);

    // Message ducking: a new message from someone else briefly lowers
    // the stream (the pop sound itself is played by the data channel,
    // respecting notification preferences).
    useEffect(() => {
        if (seenMessageCountRef.current === null) {
            seenMessageCountRef.current = messages.length;
            return;
        }
        if (messages.length > seenMessageCountRef.current) {
            const latest = messages[messages.length - 1];
            if (latest && latest.senderId !== currentParticipantId) {
                messageDuckUntilRef.current = Date.now() + MESSAGE_DUCK_MS;
            }
        }
        seenMessageCountRef.current = messages.length;
    }, [messages, currentParticipantId]);

    // Smoothly ramp share-audio volume toward the ducking target.
    // Manual mute (isMuted) always wins via the muted attribute.
    // Interval, NOT requestAnimationFrame: rAF pauses when the tab is
    // hidden / during fullscreen transitions, which left volume stuck
    // ducked (movie sound "disappearing"). The interval also acts as a
    // watchdog — target 1 always restores full volume within ~1s.
    useEffect(() => {
        if (isLocal) return;
        let last = performance.now();
        const tick = () => {
            const now = performance.now();
            const audio = audioRef.current;
            if (audio) {
                const target = duckTargetVolume({
                    options: viewingOptions,
                    speaking: anyoneSpeaking,
                    speechEndedAt: speechEndedAtRef.current,
                    messageDuckUntil: messageDuckUntilRef.current,
                    now: Date.now(),
                });
                const rampCap = attachRampVolume(now - attachStartedAtRef.current);
                audio.volume = rampVolume(audio.volume, Math.min(target, rampCap), now - last);
                // Watchdog: never sit below full volume when not ducking.
                if (target === 1 && rampCap >= 1 && audio.volume < 0.99 && now - last > 1000) audio.volume = 1;
            }
            last = now;
        };
        const timer = setInterval(tick, 60);
        const restore = () => { const a = audioRef.current; if (a && !anyoneSpeaking) { /* next tick restores */ } };
        document.addEventListener("visibilitychange", restore);
        document.addEventListener("fullscreenchange", restore);
        return () => {
            clearInterval(timer);
            document.removeEventListener("visibilitychange", restore);
            document.removeEventListener("fullscreenchange", restore);
        };
    }, [isLocal, viewingOptions, anyoneSpeaking]);

    // Report zoom presence to the sharer: immediately on threshold
    // crossing, heartbeat while zoomed, clear on unmount.
    const zoomedIn = isZoomedIn(zoom.scale);
    useEffect(() => {
        if (isLocal || !onZoomPresence) return;
        onZoomPresence(zoomedIn, zoomRef.current.scale);
        if (!zoomedIn) return;
        const timer = setInterval(() => onZoomPresence(true, zoomRef.current.scale), ZOOM_HEARTBEAT_MS);
        return () => clearInterval(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [zoomedIn, isLocal]);
    useEffect(() => () => { if (!isLocal) onZoomPresence?.(false, 1); }, [isLocal, onZoomPresence]);

    const resetZoom = () => setZoom({ scale: 1, x: 0, y: 0 });

    // Zoom badge auto-hides shortly after the last zoom/pan change so it
    // never sits over the movie; any new gesture brings it back.
    useEffect(() => {
        if (!zoomedIn) { setZoomBadgeVisible(false); return; }
        setZoomBadgeVisible(true);
        const timer = setTimeout(() => setZoomBadgeVisible(false), 2500);
        return () => clearTimeout(timer);
    }, [zoom, zoomedIn]);

    // Pinch zoom + pan + double-tap on the stage video; ctrl-wheel zoom
    // on desktop. Transform-only, so the stream itself is untouched.
    // All math goes through clampZoomTransform/zoomAtPoint so pan can
    // never leave black gaps or a stuck offset.
    const zoomBounds = () => {
        const rect = containerRef.current?.getBoundingClientRect();
        const video = videoRef.current;
        const width = rect?.width ?? 0;
        const height = rect?.height ?? 0;
        const content = letterboxedContentSize(width, height, video?.videoWidth ?? 0, video?.videoHeight ?? 0);
        return { containerWidth: width, containerHeight: height, ...content };
    };
    const focalPoint = (clientX: number, clientY: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return { x: 0, y: 0 };
        return { x: clientX - (rect.left + rect.width / 2), y: clientY - (rect.top + rect.height / 2) };
    };
    // Re-clamp on resize/orientation change so rotation never strands
    // the video off-center.
    useEffect(() => {
        const onResize = () => setZoom((prev) => clampZoomTransform(prev, zoomBounds()));
        window.addEventListener("resize", onResize);
        window.addEventListener("orientationchange", onResize);
        return () => {
            window.removeEventListener("resize", onResize);
            window.removeEventListener("orientationchange", onResize);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // Ctrl/cmd+wheel zoom at cursor; native non-passive listener so the
    // browser page-zoom can be prevented (React wheel is passive).
    useEffect(() => {
        const video = videoRef.current;
        if (!video || !renderLiveVideo || isLocal) return;
        const onWheel = (event: WheelEvent) => {
            if (!event.ctrlKey && !event.metaKey && !isZoomedIn(zoomRef.current.scale)) return;
            event.preventDefault();
            const focal = focalPoint(event.clientX, event.clientY);
            const nextScale = clampZoomScale(zoomRef.current.scale * (event.deltaY < 0 ? 1.12 : 0.89));
            setZoom(zoomAtPoint(zoomRef.current, nextScale, focal.x, focal.y, zoomBounds()));
        };
        video.addEventListener("wheel", onWheel, { passive: false });
        return () => video.removeEventListener("wheel", onWheel);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [renderLiveVideo, isLocal]);

    const handleZoomPointerDown = (event: React.PointerEvent) => {
        if (!renderLiveVideo || isLocal) return;
        try { (event.target as HTMLElement).setPointerCapture(event.pointerId); } catch { /* mouse */ }
        pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (pointersRef.current.size === 2) {
            const [a, b] = [...pointersRef.current.values()];
            pinchRef.current = {
                distance: Math.hypot(a.x - b.x, a.y - b.y),
                centerX: (a.x + b.x) / 2,
                centerY: (a.y + b.y) / 2,
            };
            panRef.current = null;
            suppressClickRef.current = Date.now();
        } else if (pointersRef.current.size === 1) {
            panRef.current = { startX: event.clientX, startY: event.clientY, originX: zoomRef.current.x, originY: zoomRef.current.y, moved: false };
            const now = Date.now();
            if (now - lastTapRef.current < 320) {
                const focal = focalPoint(event.clientX, event.clientY);
                if (isZoomedIn(zoomRef.current.scale)) resetZoom();
                else setZoom(zoomAtPoint(zoomRef.current, 2, focal.x, focal.y, zoomBounds()));
                lastTapRef.current = 0;
                suppressClickRef.current = now;
            } else {
                lastTapRef.current = now;
            }
        }
    };
    const handleZoomPointerMove = (event: React.PointerEvent) => {
        if (!pointersRef.current.has(event.pointerId)) return;
        pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (pointersRef.current.size === 2 && pinchRef.current) {
            const [a, b] = [...pointersRef.current.values()];
            const distance = Math.hypot(a.x - b.x, a.y - b.y);
            const centerX = (a.x + b.x) / 2;
            const centerY = (a.y + b.y) / 2;
            if (pinchRef.current.distance > 0) {
                // Incremental: zoom around the moving pinch center, and
                // pan by the center's own movement, in one step.
                const focal = focalPoint(centerX, centerY);
                const nextScale = clampZoomScale(zoomRef.current.scale * (distance / pinchRef.current.distance));
                const zoomed = zoomAtPoint(zoomRef.current, nextScale, focal.x, focal.y, zoomBounds());
                setZoom(clampZoomTransform({
                    scale: zoomed.scale,
                    x: zoomed.x + (centerX - pinchRef.current.centerX),
                    y: zoomed.y + (centerY - pinchRef.current.centerY),
                }, zoomBounds()));
            }
            pinchRef.current = { distance, centerX, centerY };
            suppressClickRef.current = Date.now();
        } else if (panRef.current && isZoomedIn(zoomRef.current.scale)) {
            const dx = event.clientX - panRef.current.startX;
            const dy = event.clientY - panRef.current.startY;
            if (Math.abs(dx) + Math.abs(dy) > 6) panRef.current.moved = true;
            if (panRef.current.moved) {
                suppressClickRef.current = Date.now();
                setZoom(clampZoomTransform({
                    scale: zoomRef.current.scale,
                    x: panRef.current.originX + dx,
                    y: panRef.current.originY + dy,
                }, zoomBounds()));
            }
        }
    };
    const handleZoomPointerEnd = (event: React.PointerEvent) => {
        pointersRef.current.delete(event.pointerId);
        if (pointersRef.current.size < 2) pinchRef.current = null;
        if (pointersRef.current.size === 1) {
            // Pinch -> one finger left: restart pan from here so the
            // video doesn't jump.
            const [remaining] = [...pointersRef.current.values()];
            panRef.current = { startX: remaining.x, startY: remaining.y, originX: zoomRef.current.x, originY: zoomRef.current.y, moved: true };
        } else if (pointersRef.current.size === 0) {
            panRef.current = null;
            // Snap tiny residual zoom fully back to fit.
            setZoom((prev) => clampZoomTransform(prev, zoomBounds()));
        }
    };

    // Handle Fullscreen: native where available, pseudo-fullscreen
    // (fixed stage) on iOS Safari and as the catch fallback, so the
    // chat overlay and controls survive — unlike video-only
    // webkitEnterFullscreen, which would drop them.
    const toggleFullscreen = async () => {
        if (isPseudoFullscreen) {
            setIsPseudoFullscreen(false);
            return;
        }
        if (document.fullscreenElement) {
            try { await document.exitFullscreen(); } catch { /* already out */ }
            try { (screen.orientation as ScreenOrientation & { unlock?: () => void })?.unlock?.(); } catch { /* unsupported */ }
            setIsNativeFullscreen(false);
            return;
        }
        const container = containerRef.current;
        const strategy = fullscreenStrategy(!!container && typeof container.requestFullscreen === "function");
        if (strategy === "native" && container) {
            try {
                await container.requestFullscreen();
                setIsNativeFullscreen(true);
                if (window.matchMedia("(orientation: portrait)").matches) {
                    try {
                        const orientation = screen.orientation as ScreenOrientation & { lock?: (value: "landscape") => Promise<void> };
                        await orientation?.lock?.("landscape");
                    } catch { /* iOS and many browsers do not support orientation lock */ }
                }
                return;
            } catch (err) {
                console.warn("Native fullscreen failed, using pseudo-fullscreen:", err);
            }
        }
        setIsPseudoFullscreen(true);
        setShowControls(true);
    };

    useEffect(() => {
        const handleFsChange = () => {
            setIsNativeFullscreen(!!document.fullscreenElement);
        };
        document.addEventListener("fullscreenchange", handleFsChange);
        return () => document.removeEventListener("fullscreenchange", handleFsChange);
    }, []);

    // Pseudo-fullscreen: lock body scroll + Escape exits.
    useEffect(() => {
        if (!isPseudoFullscreen) return;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") setIsPseudoFullscreen(false);
        };
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.body.style.overflow = previousOverflow;
            document.removeEventListener("keydown", onKeyDown);
        };
    }, [isPseudoFullscreen]);

    useEffect(() => {
        const query = window.matchMedia("(orientation: portrait)");
        const update = () => setIsPortrait(query.matches);
        update();
        query.addEventListener?.("change", update);
        return () => query.removeEventListener?.("change", update);
    }, []);

    useEffect(() => {
        chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [messages, showChat]);

    useEffect(() => {
        if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
        if (!isFullscreen) {
            setShowControls(true);
            return;
        }
        if (showChat) { setShowControls(true); return; }
        if (showControls) hideControlsTimer.current = setTimeout(() => setShowControls(false), 4500);
        return () => {
            if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
        };
    }, [isFullscreen, showControls, showChat]);

    useEffect(() => () => {
        if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
    }, []);

    const revealControls = () => {
        setShowControls(true);
        if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
        if (isFullscreen) hideControlsTimer.current = setTimeout(() => setShowControls(false), 4500);
    };

    return (
        <div
            ref={containerRef}
            data-zoom-stage
            onPointerMove={revealControls}
            onClick={(event) => {
                if (!isLocal && needsTapForSound) playShareAudio();
                // Tap the video/stage itself toggles chrome in fullscreen;
                // taps on buttons/inputs keep their own behavior.
                if (!isFullscreen) return;
                if (Date.now() - suppressClickRef.current < 400) return;
                const target = event.target as HTMLElement;
                if (target === containerRef.current || target === videoRef.current) {
                    setShowControls((visible) => !visible);
                }
            }}
            className={`relative w-full h-full rounded-2xl overflow-hidden bg-black flex items-center justify-center border border-[#252525] shadow-2xl group ${
                isPseudoFullscreen
                    ? "screen-share-pseudo-fullscreen"
                    : isNativeFullscreen
                      ? "rounded-none border-none screen-share-fullscreen"
                      : ""
            }`}
        >
            {renderLiveVideo ? (
                <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted={isLocal}
                    className="absolute inset-0 w-full h-full object-contain touch-none"
                    style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` }}
                    onPointerDown={handleZoomPointerDown}
                    onPointerMove={handleZoomPointerMove}
                    onPointerUp={handleZoomPointerEnd}
                    onPointerCancel={handleZoomPointerEnd}
                />
            ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[radial-gradient(ellipse_at_center,#12202a_0%,#070707_70%)] px-6 text-center">
                    <span className="flex h-16 w-16 items-center justify-center rounded-2xl border border-brand/30 bg-brand/10 text-brand">
                        <MonitorUp className="h-8 w-8" aria-hidden />
                    </span>
                    <p className="text-lg font-bold text-white">You&apos;re sharing your screen</p>
                    <p className="max-w-sm text-sm leading-relaxed text-gray-300">
                        Everyone in the room sees it live at {shareQualityOption(qualityMode).name} {shareQualityOption(qualityMode).spec}.
                        Your own preview is hidden so sharing your whole screen doesn&apos;t mirror into itself.
                    </p>
                    {onStopSharing && (
                        <button onClick={onStopSharing} className="mt-1 rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white shadow-lg transition-colors hover:bg-rose-500">
                            Stop sharing
                        </button>
                    )}
                </div>
            )}
            {isFullscreen && isPortrait && (
                <div className="pointer-events-none absolute bottom-[calc(5.5rem+env(safe-area-inset-bottom,0px))] left-1/2 -translate-x-1/2 z-30 whitespace-nowrap rounded-full border border-white/15 bg-black/75 px-4 py-2 text-xs text-white shadow-lg sm:hidden" role="status">
                    Rotate your phone for a wider view
                </div>
            )}
            {fullscreenHint && <div className="pointer-events-none absolute bottom-[calc(5.5rem+env(safe-area-inset-bottom,0px))] left-1/2 -translate-x-1/2 z-40 max-w-[calc(100%-2rem)] rounded-xl border border-white/15 bg-black/90 px-4 py-3 text-center text-xs text-white shadow-xl" role="status">{fullscreenHint}</div>}

            {/* Audio Element for Screen Audio */}
            {!isLocal && <audio ref={audioRef} autoPlay playsInline muted={isMuted} />}
            {!isLocal && needsTapForSound && !isMuted && (
                <button
                    type="button"
                    onClick={(event) => { event.stopPropagation(); playShareAudio(); }}
                    className="absolute bottom-20 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 rounded-full border border-brand/40 bg-black/85 px-4 py-2 text-xs font-semibold text-brand shadow-lg"
                    aria-label="Tap for sound"
                >
                    <Volume2 className="w-4 h-4" /> Tap for sound
                </button>
            )}

            {/* Live Screen Chat Overlay mounted over the video */}
            <ScreenChatOverlay messages={messages} currentParticipantId={currentParticipantId} config={overlayConfig} />

            {/* Top Floating Controls Bar */}
            <div className={`absolute top-[calc(0.75rem+env(safe-area-inset-top,0px))] left-[max(0.75rem,env(safe-area-inset-left,0px))] right-[max(0.75rem,env(safe-area-inset-right,0px))] flex items-center justify-between z-40 pointer-events-none transition-opacity ${isFullscreen && !showControls ? "opacity-0 [&_*]:pointer-events-none" : "opacity-100"}`}>
                <div className="flex items-center gap-2 pointer-events-auto">
                    <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-950/80 border border-white/10 backdrop-blur-md text-xs font-semibold text-white shadow-lg">
                        <Monitor className="w-4 h-4 text-brand" />
                        <span>{isMovieStream ? (participant.name || "🎬 Movie") : <>{participant.name || participant.identity}&apos;s Screen</>}</span>
                        {isLocal && (
                            <span className="text-[10px] bg-violet-500/20 text-violet-200 px-1.5 py-0.5 rounded">
                                Sharing
                            </span>
                        )}
                    </div>

                    {/* Actual stream resolution and FPS badge */}
                    <div className={`hidden sm:flex min-w-[5.5rem] justify-center items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-950/80 border border-white/10 backdrop-blur-md text-[11px] font-mono text-emerald-400 shadow-lg ${actualResolution ? "" : "invisible"}`} aria-hidden={!actualResolution}>
                        <span>{actualResolution ? `${actualResolution.width}x${actualResolution.height}` : "0000x0000"}</span>
                    </div>
                </div>

                <div className={`flex items-center gap-1.5 pointer-events-auto ${showChat ? "invisible" : ""}`}>
                    <button
                        onClick={() => { setShowChat((visible) => !visible); onOpenChat(); }}
                        className="relative p-2 rounded-xl bg-black/80 hover:bg-[#202020] border border-white/10 backdrop-blur-md text-white shadow-lg min-w-11 min-h-11"
                        title={showChat ? "Close chat" : "Open chat"}
                        aria-label={showChat ? "Close chat" : "Open chat"}
                    >
                        <MessageSquare className="w-4 h-4" />
                        {unreadCount > 0 && !showChat && <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full bg-brand text-black text-[9px] font-bold flex items-center justify-center">{unreadCount > 9 ? "9+" : unreadCount}</span>}
                    </button>
                    {/* Viewing options: ducking, chat overlay, notifications */}
                    <button
                        onClick={() => setShowOptions((visible) => !visible)}
                        className="flex min-h-11 items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-950/80 hover:bg-slate-900 border border-white/10 backdrop-blur-md text-xs font-medium text-slate-200 transition-colors shadow-lg"
                        title="Viewing options"
                        aria-label="Viewing options"
                        aria-expanded={showOptions}
                    >
                        <Sliders className="w-3.5 h-3.5 text-violet-300" />
                        <span className="hidden md:inline">Options</span>
                    </button>

                    {/* Screen Audio mute toggle if remote */}
                    {!isLocal && (
                        <button
                            onClick={() => setIsMuted(prev => !prev)}
                            className="p-2 rounded-xl bg-slate-950/80 hover:bg-slate-900 border border-white/10 backdrop-blur-md text-slate-200 transition-colors shadow-lg"
                            title={isMuted ? "Unmute Screen Audio" : "Mute Screen Audio"}
                            aria-label={isMuted ? "Unmute screen audio" : "Mute screen audio"}
                            aria-pressed={isMuted}
                        >
                            {isMuted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4" />}
                        </button>
                    )}

                    {/* Fullscreen button (remote/movie only; local placeholder
                        fullscreen would just magnify the placeholder) */}
                    {renderLiveVideo && (
                    <button
                        onClick={toggleFullscreen}
                        className="p-2 rounded-xl bg-slate-950/80 hover:bg-slate-900 border border-white/10 backdrop-blur-md text-slate-200 transition-colors shadow-lg"
                        title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                        aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
                    >
                        {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                    </button>
                    )}

                    {/* Stop sharing button if local */}
                    {isLocal && onStopSharing && (
                        <button
                            onClick={onStopSharing}
                            className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold shadow-lg transition-colors"
                        >
                            Stop Sharing
                        </button>
                    )}
                </div>
            </div>

            {isFullscreen && (
                <div className={`absolute bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] left-[max(0.75rem,env(safe-area-inset-left,0px))] right-[max(0.75rem,env(safe-area-inset-right,0px))] z-50 flex items-center gap-2 transition-opacity ${showControls ? "opacity-100" : "pointer-events-none opacity-0"}`}>
                    <button
                        onClick={toggleFullscreen}
                        className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-white/15 bg-black/85 px-3 py-2 text-xs font-semibold text-white shadow-lg backdrop-blur-md"
                        aria-label="Exit fullscreen"
                    >
                        <Minimize2 className="h-4 w-4" aria-hidden /> Exit
                    </button>
                    <div className="flex flex-1 items-center justify-center gap-2">
                        {onToggleMic && (
                            <button
                                onClick={onToggleMic}
                                className={`flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-white/15 shadow-lg backdrop-blur-md ${isMicEnabled ? "bg-black/85 text-white" : "bg-rose-600 text-white"}`}
                                aria-label={isMicEnabled ? "Mute microphone" : "Unmute microphone"}
                                aria-pressed={!isMicEnabled}
                            >
                                {isMicEnabled ? <Mic className="h-5 w-5" aria-hidden /> : <MicOff className="h-5 w-5" aria-hidden />}
                            </button>
                        )}
                        <button
                            onClick={() => { setShowChat((visible) => !visible); onOpenChat(); }}
                            className="relative flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-white/15 bg-black/85 text-white shadow-lg backdrop-blur-md"
                            aria-label={showChat ? "Close chat" : "Open chat"}
                        >
                            <MessageSquare className="h-5 w-5" aria-hidden />
                            {unreadCount > 0 && !showChat && <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[9px] font-bold text-black">{unreadCount > 9 ? "9+" : unreadCount}</span>}
                        </button>
                        {!isLocal && (
                            <button
                                onClick={() => setIsMuted((prev) => !prev)}
                                className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-white/15 bg-black/85 text-white shadow-lg backdrop-blur-md"
                                aria-label={isMuted ? "Unmute screen audio" : "Mute screen audio"}
                                aria-pressed={isMuted}
                            >
                                {isMuted ? <VolumeX className="h-5 w-5 text-rose-400" aria-hidden /> : <Volume2 className="h-5 w-5" aria-hidden />}
                            </button>
                        )}
                        {onLeaveRoom && (
                            <button
                                onClick={onLeaveRoom}
                                className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-rose-500/40 bg-rose-600/25 text-rose-200 shadow-lg backdrop-blur-md"
                                aria-label="Leave room"
                            >
                                <PhoneOff className="h-5 w-5" aria-hidden />
                            </button>
                        )}
                    </div>
                    {/* Balances the Exit button so controls stay centered on wide screens */}
                    <div className="hidden w-[4.75rem] shrink-0 min-[560px]:block" aria-hidden />
                </div>
            )}

            {additionalSharerNames.length > 0 && (
                <p role="status" className="absolute left-3 top-16 z-40 max-w-[calc(100%-1.5rem)] rounded-xl border border-amber-400/30 bg-black/90 px-3 py-2 text-xs text-amber-100">
                    Only the first screen share is shown — you can still hear the others. Also sharing: {additionalSharerNames.join(", ")}.
                </p>
            )}
            {!isLocal && zoomedIn && zoomBadgeVisible && (
                <div className="absolute bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/15 bg-black/85 px-3 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur-md">
                    <Search className="h-3.5 w-3.5 text-brand" aria-hidden />
                    {Math.round(zoom.scale * 100)}%
                    <button onClick={resetZoom} className="rounded-full bg-white/10 px-2 py-0.5 hover:bg-white/20" aria-label="Reset zoom">
                        Reset
                    </button>
                </div>
            )}

            {isLocal && zoomers.length > 0 && (
                <div className="absolute left-[max(0.75rem,env(safe-area-inset-left,0px))] top-16 z-40 flex max-w-[calc(100%-1.5rem)] flex-col gap-1.5" role="status" aria-label="Viewers zooming in">
                    {zoomers.map((zoomer) => (
                        <span key={zoomer.identity} className="flex items-center gap-1.5 rounded-xl border border-brand/30 bg-black/85 px-3 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur-md">
                            <Search className="h-3.5 w-3.5 text-brand" aria-hidden />
                            {zoomer.name} is zooming in
                        </span>
                    ))}
                </div>
            )}

            {showOptions && (
                <section
                    className="absolute right-[max(0.75rem,env(safe-area-inset-right,0px))] top-[calc(4rem+env(safe-area-inset-top,0px))] z-[60] flex max-h-[calc(100dvh-5.5rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] w-[min(20rem,calc(100%-1.5rem))] flex-col rounded-2xl border border-white/15 bg-black/90 shadow-2xl backdrop-blur-xl"
                    aria-label="Viewing options"
                >
                    <header className="flex shrink-0 items-center justify-between px-4 pt-4 pb-2">
                        <h3 className="text-sm font-bold text-white">Options</h3>
                        <button onClick={() => setShowOptions(false)} className="grid min-h-11 min-w-11 place-items-center rounded-xl border border-white/15 bg-white/10 text-gray-100 hover:bg-white/20" aria-label="Close options">
                            <X className="h-5 w-5" />
                        </button>
                    </header>
                    <div className="min-h-0 space-y-2 overflow-y-auto scrollable-panel px-4 pb-4">
                        <OptionToggle
                            label="Lower stream when someone speaks"
                            description="Movie sound dips while anyone talks on mic, then comes back."
                            checked={viewingOptions.voiceDucking}
                            onChange={(checked) => updateViewingOptions({ voiceDucking: checked })}
                        />
                        <OptionToggle
                            label="Lower stream on chat message"
                            description="Stream dips briefly with a pop when a message arrives."
                            checked={viewingOptions.messageDucking}
                            onChange={(checked) => updateViewingOptions({ messageDucking: checked })}
                        />
                        <OptionToggle
                            label="Chat overlay on stream"
                            description="Floating messages over the shared screen."
                            checked={overlayConfig.enabled}
                            onChange={(checked) => setOverlayConfig((prev) => {
                                const next = { ...prev, enabled: checked };
                                try { localStorage.setItem(OVERLAY_CONFIG_KEY, JSON.stringify(next)); } catch {}
                                return next;
                            })}
                        />
                        <button
                            onClick={() => { setShowOptions(false); setShowOverlaySettings(true); }}
                            className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2.5 text-left text-xs font-semibold text-slate-200 hover:bg-white/10"
                        >
                            Chat overlay style…
                        </button>
                        <div className="rounded-xl border border-white/10 bg-white/5 px-3 py-2.5">
                            <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                                <Bell className="h-3.5 w-3.5 text-brand" aria-hidden /> Message notifications
                            </p>
                            <p className="mt-1 text-[11px] leading-relaxed text-slate-300">
                                {notificationPermission === "granted"
                                    ? "On — chat messages notify you while sharing or when this tab is hidden."
                                    : notificationPermission === "denied"
                                      ? "Blocked in browser settings. Allow notifications for this site to get chat alerts while sharing."
                                      : notificationPermission === "unsupported"
                                        ? "Not available in this browser (iPhone home-screen apps can't show these yet). Messages still appear in the room."
                                        : "Get a browser notification for chat messages while you share your screen or watch in another app."}
                            </p>
                            {notificationPermission === "default" && onRequestNotifications && (
                                <button
                                    onClick={onRequestNotifications}
                                    className="mt-2 rounded-lg bg-brand px-3 py-1.5 text-xs font-bold text-black hover:opacity-90"
                                >
                                    Enable notifications
                                </button>
                            )}
                        </div>
                        {!isLocal && (
                            <p className="px-1 text-[11px] text-slate-400">Pinch or double-tap the stream to zoom in.</p>
                        )}
                    </div>
                </section>
            )}

            {isLocal && onChangeQualityMode && (
                <div className="absolute bottom-3 left-3 z-40">
                    {showQualityPicker && (
                        <div className="absolute bottom-full left-0 mb-2 w-[min(21rem,calc(100vw-2rem))] max-h-[70dvh] overflow-y-auto scrollable-panel rounded-2xl border border-[#2a2a2a] bg-[#111111] p-3 shadow-2xl">
                            <ShareQualityPicker
                                qualityMode={qualityMode}
                                isSharing
                                onChangeQualityMode={(mode) => { onChangeQualityMode(mode); setShowQualityPicker(false); }}
                            />
                        </div>
                    )}
                    <button
                        type="button"
                        onClick={() => setShowQualityPicker((v) => !v)}
                        aria-expanded={showQualityPicker}
                        aria-label={`Share quality: ${shareQualityOption(qualityMode).name} ${shareQualityOption(qualityMode).spec}. Change quality`}
                        className="flex items-center gap-2 rounded-xl border border-white/10 bg-black/85 px-3 py-2 text-xs font-semibold text-gray-100 backdrop-blur-md transition-colors hover:bg-black"
                    >
                        <Monitor className="h-3.5 w-3.5 text-brand" aria-hidden />
                        {shareQualityOption(qualityMode).name} · {shareQualityOption(qualityMode).spec}
                        <ChevronUp className={`h-3.5 w-3.5 transition-transform ${showQualityPicker ? "rotate-180" : ""}`} aria-hidden />
                    </button>
                </div>
            )}

            {showChat && (
                <section className={`absolute z-[60] right-[max(0.75rem,env(safe-area-inset-right,0px))] top-[calc(4rem+env(safe-area-inset-top,0px))] w-[min(22rem,calc(100%-1.5rem))] flex flex-col rounded-2xl border border-white/15 bg-black/80 backdrop-blur-xl shadow-2xl ${isFullscreen ? "bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))]" : "bottom-3 max-h-[min(34rem,calc(100%-5rem))]"}`} aria-label="Screen share chat">
                    <header className="h-12 flex items-center justify-between px-3 border-b border-white/10 shrink-0">
                        <div className="text-sm font-semibold">Messages ({messages.length})</div>
                        <button onClick={() => setShowChat(false)} className="min-w-11 min-h-11 grid place-items-center rounded-xl border border-white/15 bg-white/10 text-gray-100 hover:bg-white/20 hover:text-white" aria-label="Close chat" title="Close chat"><X className="w-5 h-5" /></button>
                    </header>
                    <div className="flex-1 min-h-0 overflow-y-auto scrollable-panel p-3 space-y-3" role="log" aria-live="polite">
                        {messages.slice(-300).map((message) => <div key={message.id} className="text-sm"><div className="text-xs text-brand font-semibold">{message.senderName} <span className="text-gray-300 font-normal">{new Date(message.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span></div><p className="mt-0.5 text-gray-100 break-words [overflow-wrap:anywhere]">{message.text}</p></div>)}
                        <div ref={chatEndRef} />
                    </div>
                    <form className="p-2 border-t border-white/10 shrink-0" onSubmit={(event) => { event.preventDefault(); const clean = chatText.trim().slice(0, 2000); if (clean) onSendMessage(clean); setChatText(""); }}>
                        <div className="flex gap-2">
                        <input value={chatText} onChange={(event) => setChatText(event.target.value.slice(0, 2000))} maxLength={2000} placeholder="Message everyone" className="min-w-0 flex-1 h-11 rounded-xl bg-white/10 px-3 text-sm text-white placeholder:text-gray-300 outline-none focus:ring-2 focus:ring-brand" aria-label="Chat message" />
                        <button type="submit" disabled={!chatText.trim()} className="w-11 h-11 rounded-xl bg-brand text-black grid place-items-center disabled:opacity-40" aria-label="Send message"><Send className="w-4 h-4" /></button>
                        </div>
                        <div className="mt-1 text-right text-[10px] text-gray-300" aria-live="polite">{chatText.length}/2000</div>
                    </form>
                </section>
            )}

            {/* Screen Chat Overlay Settings Modal */}
            <ScreenChatOverlaySettings
                isOpen={showOverlaySettings}
                onClose={() => setShowOverlaySettings(false)}
                config={overlayConfig}
                onChange={updates => setOverlayConfig(prev => ({ ...prev, ...updates }))}
            />
        </div>
    );
}

function OptionToggle({
    label,
    description,
    checked,
    onChange,
}: {
    label: string;
    description: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
}) {
    return (
        <div className="flex w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/5 px-3 py-2">
            <span className="min-w-0">
                <span className="block text-xs font-semibold text-slate-100">{label}</span>
                <span className="mt-0.5 block text-[11px] leading-snug text-slate-300">{description}</span>
            </span>
            <ToggleSwitch checked={checked} onToggle={() => onChange(!checked)} label={label} />
        </div>
    );
}
