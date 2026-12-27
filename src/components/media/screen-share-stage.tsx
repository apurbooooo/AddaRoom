"use client";

import { ScreenChatOverlay } from "@/components/chat/screen-chat-overlay";
import { ScreenChatOverlaySettings, loadOverlayConfig } from "@/components/chat/screen-chat-overlay-settings";
import { ChatMessagePacket, OverlayChatConfig, ScreenShareQualityMode } from "@/types";
import { Participant, Track, TrackPublication } from "livekit-client";
import { ChevronUp, Maximize2, Minimize2, MessageSquare, Monitor, MonitorUp, Send, Sliders, Volume2, VolumeX, X } from "lucide-react";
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
}: ScreenShareStageProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const videoRef = useRef<HTMLVideoElement>(null);
    const audioRef = useRef<HTMLAudioElement>(null);

    const [isFullscreen, setIsFullscreen] = useState(false);
    const [actualResolution, setActualResolution] = useState<{ width: number; height: number } | null>(null);
    const [isMuted, setIsMuted] = useState(false);
    const [showOverlaySettings, setShowOverlaySettings] = useState(false);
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
            position: "bottom-left",
            fadeOutSeconds: 8,
            hideOwnMessages: false,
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
                screenTrackPub.track.attach(videoRef.current);
            }

            // Check for screen audio
            screenAudioPub = participant.getTrackPublication(Track.Source.ScreenShareAudio);
            if (screenAudioPub?.track && audioRef.current && !isLocal) {
                screenAudioPub.track.attach(audioRef.current);
                audioRef.current.play().catch(() => {});
            }
        };

        attachTrack();

        const handleTrackSubscribed = (track: any) => {
            if (track.source === Track.Source.ScreenShare && videoRef.current) {
                track.attach(videoRef.current);
                screenTrackPub = participant.getTrackPublication(Track.Source.ScreenShare);
            }
            if (track.source === Track.Source.ScreenShareAudio && audioRef.current && !isLocal) {
                track.attach(audioRef.current);
                audioRef.current.play().catch(() => {});
                screenAudioPub = participant.getTrackPublication(Track.Source.ScreenShareAudio);
            }
        };

        const handleTrackUnsubscribed = (track: any) => {
            if (track.source === Track.Source.ScreenShare && videoRef.current) track.detach(videoRef.current);
            if (track.source === Track.Source.ScreenShareAudio && audioRef.current) track.detach(audioRef.current);
        };
        const handleTrackPublished = (publication: any) => {
            if (publication?.source === Track.Source.ScreenShare || publication?.source === Track.Source.ScreenShareAudio) attachTrack();
        };
        const handleTrackUnpublished = (publication: any) => {
            if (publication?.source === Track.Source.ScreenShare && videoRef.current) publication.track?.detach(videoRef.current);
            if (publication?.source === Track.Source.ScreenShareAudio && audioRef.current) publication.track?.detach(audioRef.current);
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

    // Handle Fullscreen
    const toggleFullscreen = async () => {
        if (!containerRef.current) return;
        if (!document.fullscreenElement && typeof containerRef.current.requestFullscreen !== "function") {
            showFullscreenHint("Fullscreen is unavailable in this browser. Rotate your phone or add AddaRoom to your Home Screen for a room-like view.");
            return;
        }
        try {
            if (!document.fullscreenElement) {
                await containerRef.current.requestFullscreen();
                setIsFullscreen(true);
                if (window.matchMedia("(orientation: portrait)").matches) {
                    try {
                        const orientation = screen.orientation as ScreenOrientation & { lock?: (value: "landscape") => Promise<void> };
                        await orientation?.lock?.("landscape");
                    } catch { /* iOS and many browsers do not support orientation lock */ }
                }
            } else {
                await document.exitFullscreen();
                try { (screen.orientation as ScreenOrientation & { unlock?: () => void })?.unlock?.(); } catch { /* unsupported */ }
                setIsFullscreen(false);
            }
        } catch (err) {
            console.warn("Fullscreen toggle error:", err);
            showFullscreenHint("Your browser could not enter fullscreen. Rotate your phone to view the shared screen wider.");
        }
    };

    useEffect(() => {
        const handleFsChange = () => {
            setIsFullscreen(!!document.fullscreenElement);
        };
        document.addEventListener("fullscreenchange", handleFsChange);
        return () => document.removeEventListener("fullscreenchange", handleFsChange);
    }, []);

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
        if (showControls) hideControlsTimer.current = setTimeout(() => setShowControls(false), 4500);
        return () => {
            if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
        };
    }, [isFullscreen, showControls]);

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
            onPointerMove={revealControls}
            onTouchStart={revealControls}
            className={`relative w-full h-full rounded-2xl overflow-hidden bg-black flex items-center justify-center border border-[#252525] shadow-2xl group ${
                isFullscreen ? "rounded-none border-none screen-share-fullscreen" : ""
            }`}
        >
            {renderLiveVideo ? (
                <video ref={videoRef} autoPlay playsInline muted={isLocal} className="w-full h-full object-contain" />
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
                <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-30 rounded-full border border-white/15 bg-black/75 px-4 py-2 text-xs text-white shadow-lg sm:hidden" role="status">
                    Rotate your phone for a wider view
                </div>
            )}
            {fullscreenHint && <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-40 max-w-[calc(100%-2rem)] rounded-xl border border-white/15 bg-black/90 px-4 py-3 text-center text-xs text-white shadow-xl" role="status">{fullscreenHint}</div>}

            {/* Audio Element for Screen Audio */}
            {!isLocal && <audio ref={audioRef} autoPlay playsInline muted={isMuted} />}

            {/* Live Screen Chat Overlay mounted over the video */}
            <ScreenChatOverlay messages={messages} currentParticipantId={currentParticipantId} config={overlayConfig} />

            {/* Top Floating Controls Bar */}
            <div className={`absolute top-3 left-3 right-3 flex items-center justify-between z-40 pointer-events-none transition-opacity ${isFullscreen && !showControls ? "opacity-0" : "opacity-100"}`}>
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
                    {actualResolution && (
                        <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-950/80 border border-white/10 backdrop-blur-md text-[11px] font-mono text-emerald-400 shadow-lg">
                            <span>
                                {actualResolution.width}x{actualResolution.height}
                            </span>
                        </div>
                    )}
                </div>

                <div className="flex items-center gap-1.5 pointer-events-auto">
                    <button
                        onClick={() => { setShowChat((visible) => !visible); onOpenChat(); }}
                        className="relative p-2 rounded-xl bg-black/80 hover:bg-[#202020] border border-white/10 backdrop-blur-md text-white shadow-lg min-w-11 min-h-11"
                        title={showChat ? "Close chat" : "Open chat"}
                        aria-label={showChat ? "Close chat" : "Open chat"}
                    >
                        <MessageSquare className="w-4 h-4" />
                        {unreadCount > 0 && !showChat && <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full bg-brand text-black text-[9px] font-bold flex items-center justify-center">{unreadCount > 9 ? "9+" : unreadCount}</span>}
                    </button>
                    {/* Overlay settings button */}
                    <button
                        onClick={() => setShowOverlaySettings(true)}
                        className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-950/80 hover:bg-slate-900 border border-white/10 backdrop-blur-md text-xs font-medium text-slate-200 transition-colors shadow-lg"
                        title="Configure Live Screen Chat Overlay"
                        aria-label="Configure live screen chat overlay"
                    >
                        <Sliders className="w-3.5 h-3.5 text-violet-300" />
                        <span className="hidden md:inline">Chat Overlay</span>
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

            {additionalSharerNames.length > 0 && (
                <p role="status" className="absolute left-3 top-16 z-40 max-w-[calc(100%-1.5rem)] rounded-xl border border-amber-400/30 bg-black/90 px-3 py-2 text-xs text-amber-100">
                    Only the first screen share is shown. Also sharing: {additionalSharerNames.join(", ")}.
                </p>
            )}
            {isLocal && onChangeQualityMode && (
                <div className="absolute bottom-3 left-3 z-40">
                    {showQualityPicker && (
                        <div className="absolute bottom-full left-0 mb-2 w-[min(21rem,calc(100vw-2rem))] max-h-[70dvh] overflow-y-auto rounded-2xl border border-[#2a2a2a] bg-[#111111] p-3 shadow-2xl">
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
                <section className="absolute z-40 right-3 top-16 bottom-3 w-[min(22rem,calc(100%-1.5rem))] max-h-[min(34rem,calc(100%-5rem))] flex flex-col rounded-2xl border border-white/15 bg-black/80 backdrop-blur-xl shadow-2xl" aria-label="Screen share chat">
                    <header className="h-12 flex items-center justify-between px-3 border-b border-white/10 shrink-0">
                        <div className="text-sm font-semibold">Messages ({messages.length})</div>
                        <button onClick={() => setShowChat(false)} className="min-w-11 min-h-11 grid place-items-center text-gray-300 hover:text-white" aria-label="Close chat"><X className="w-4 h-4" /></button>
                    </header>
                    <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3" role="log" aria-live="polite">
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
