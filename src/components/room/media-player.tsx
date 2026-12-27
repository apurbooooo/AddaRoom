"use client";

import React, { useRef, useEffect, useState } from "react";
import { Play, Pause } from "lucide-react";
import { MediaQueueItem } from "@/types";
import { parseSoundCloudUrl, parseSpotifyUrl } from "@/lib/media-source-validation";

interface MediaPlayerProps {
  item: MediaQueueItem;
  isPlaying: boolean;
  currentTime: number;
  isHost: boolean;
  onPlay: () => void;
  onPause: () => void;
  onSeek: (time: number) => void;
  onEnded: () => void;
  onTimeUpdate?: (time: number) => void;
}

function getYouTubeId(src: string): string | null {
  try {
    const url = new URL(src);
    const host = url.hostname.toLowerCase();
    if (host === "youtu.be" || host.endsWith(".youtu.be")) {
      return url.pathname.slice(1).split("/")[0] || null;
    }
    if (host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtube-nocookie.com" || host.endsWith(".youtube-nocookie.com")) {
      return url.searchParams.get("v") || url.pathname.split("/").filter(Boolean).pop() || null;
    }
    return null;
  } catch {
    return null;
  }
}

function YouTubePlayer({ item, isPlaying, currentTime, isHost, onPlay, onPause, onEnded, onTimeUpdate }: MediaPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<any>(null);
  const suppressEventsRef = useRef(false);
  const suppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastReportedTimeRef = useRef(0);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const videoId = getYouTubeId(item.src);

  // Latest callbacks/state in refs so the player is created once per video,
  // not destroyed/recreated when callback identities change.
  const callbacksRef = useRef({ onPlay, onPause, onEnded, onTimeUpdate, isHost, isPlaying, currentTime });
  callbacksRef.current = { onPlay, onPause, onEnded, onTimeUpdate, isHost, isPlaying, currentTime };

  const suppressBriefly = () => {
    suppressEventsRef.current = true;
    if (suppressTimerRef.current) clearTimeout(suppressTimerRef.current);
    suppressTimerRef.current = setTimeout(() => { suppressEventsRef.current = false; }, 150);
  };

  useEffect(() => {
    if (!videoId || !containerRef.current) return;
    let cancelled = false;
    let pollTimer: number | null = null;
    let restoreReady: (() => void) | null = null;
    const previousReady = (window as any).onYouTubeIframeAPIReady;
    const start = () => {
      if (cancelled || !containerRef.current || !(window as any).YT?.Player) return;
      playerRef.current?.destroy?.();
      const node = document.createElement("div");
      containerRef.current.replaceChildren(node);
      playerRef.current = new (window as any).YT.Player(node, {
        videoId,
        playerVars: { controls: callbacksRef.current.isHost ? 1 : 0, playsinline: 1, rel: 0, modestbranding: 1, origin: window.location.origin },
        events: {
          onReady: (event: any) => {
            setPlayerError(null);
            const { isPlaying: shouldPlay, currentTime: startAt } = callbacksRef.current;
            if (startAt > 1) event.target.seekTo?.(startAt, true);
            if (shouldPlay) {
              suppressBriefly();
              event.target.playVideo?.();
            }
          },
          onStateChange: (event: any) => {
            const cb = callbacksRef.current;
            if (!cb.isHost || suppressEventsRef.current) return;
            if (event.data === 1) cb.onPlay();
            if (event.data === 2) cb.onPause();
            if (event.data === 0) cb.onEnded();
          },
          onError: () => {
            setPlayerError("This YouTube video could not be played here (it may be private or embedding-disabled).");
            callbacksRef.current.onPause();
          },
        },
      });
    };
    if ((window as any).YT?.Player) {
      start();
    } else {
      if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
        const script = document.createElement("script");
        script.src = "https://www.youtube.com/iframe_api";
        document.head.appendChild(script);
      }
      const readyHandler = () => { previousReady?.(); start(); };
      (window as any).onYouTubeIframeAPIReady = readyHandler;
      pollTimer = window.setInterval(() => {
        if ((window as any).YT?.Player) {
          if (pollTimer) window.clearInterval(pollTimer);
          pollTimer = null;
          start();
        }
      }, 100);
      // Restore the previous global handler on cleanup if it is still ours.
      restoreReady = () => {
        if ((window as any).onYouTubeIframeAPIReady === readyHandler) {
          (window as any).onYouTubeIframeAPIReady = previousReady;
        }
      };
    }
    return () => {
      cancelled = true;
      if (pollTimer) window.clearInterval(pollTimer);
      restoreReady?.();
      if (suppressTimerRef.current) clearTimeout(suppressTimerRef.current);
      playerRef.current?.destroy?.();
      playerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player?.getPlayerState) return;
    suppressBriefly();
    if (isPlaying) player.playVideo?.(); else player.pauseVideo?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player?.getCurrentTime) return;
    const drift = Math.abs((player.getCurrentTime?.() || 0) - currentTime);
    if (drift > 1.25) {
      suppressBriefly();
      player.seekTo?.(currentTime, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTime]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const player = playerRef.current;
      if (!player?.getCurrentTime) return;
      const time = player.getCurrentTime();
      if (Math.abs(time - lastReportedTimeRef.current) > 0.05) {
        lastReportedTimeRef.current = time;
        callbacksRef.current.onTimeUpdate?.(time);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, []);

  if (!videoId) return <div role="alert" className="grid h-full place-items-center bg-black p-6 text-sm text-rose-300">This YouTube URL could not be embedded.</div>;
  return (
    <div className="relative h-full w-full bg-black">
      <div ref={containerRef} className="h-full w-full [&_iframe]:h-full [&_iframe]:w-full" aria-label={`${item.title} YouTube player`} />
      {playerError && (
        <p role="alert" className="absolute inset-x-3 bottom-3 rounded-xl border border-rose-500/30 bg-black/90 px-3 py-2 text-center text-xs text-rose-200">{playerError}</p>
      )}
    </div>
  );
}

export function MediaPlayer({
  item,
  isPlaying,
  currentTime,
  isHost,
  onPlay,
  onPause,
  onSeek,
  onEnded,
  onTimeUpdate,
}: MediaPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [videoError, setVideoError] = useState<string | null>(null);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;

  // Sync isPlaying → video element; also (re)start on source change.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || item.type === "youtube" || item.type === "spotify" || item.type === "soundcloud") return;
    setVideoError(null);
    if (isPlayingRef.current) {
      video.play().catch(() => {
        setVideoError("Playback was blocked by the browser — press play to start.");
      });
    } else {
      video.pause();
    }
  }, [isPlaying, item.src, item.type]);

  // Sync seeked time from host → video element
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const diff = Math.abs(video.currentTime - currentTime);
    // Only seek if significantly out of sync (> 1 second drift)
    if (diff > 1) {
      video.currentTime = currentTime;
    }
  }, [currentTime]);

  const handleVideoPlay = () => {
    if (isHost) onPlay();
  };

  const handleVideoPause = () => {
    if (isHost) onPause();
  };

  const handleVideoSeeked = () => {
    const video = videoRef.current;
    if (!video || !isHost) return;
    onSeek(video.currentTime);
  };

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    onTimeUpdate?.(video.currentTime);
  };

  if (item.type === "spotify" || item.type === "soundcloud") {
    // Re-derive the embed URL from the validated canonical link; never
    // iframe an arbitrary stored src.
    const embedUrl =
      item.type === "spotify" ? parseSpotifyUrl(item.src)?.embedUrl : parseSoundCloudUrl(item.src)?.embedUrl;
    const label = item.type === "spotify" ? "Spotify" : "SoundCloud";
    if (!embedUrl) {
      return <div role="alert" className="grid h-full place-items-center bg-black p-6 text-sm text-rose-300">This {label} link could not be embedded.</div>;
    }
    return (
      <div className="relative w-full h-full flex flex-col bg-black">
        <iframe
          key={embedUrl}
          src={embedUrl}
          title={`${item.title} ${label} player`}
          className="w-full flex-1 min-h-0 border-0"
          allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
          loading="lazy"
        />
        <div className="px-3 py-1.5 bg-black/70 text-xs text-gray-300 text-center">
          {label} embeds play per person — press play in the player to listen together
        </div>
      </div>
    );
  }

  if (item.type === "youtube") {
    return (
      <div className="relative w-full h-full flex flex-col">
        <YouTubePlayer {...{ item, isPlaying, currentTime, isHost, onPlay, onPause, onSeek, onEnded, onTimeUpdate }} />
        {!isHost && (
          <div className="px-3 py-1.5 bg-black/70 text-xs text-gray-300 text-center">
            Host controls YouTube playback
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative w-full h-full bg-black flex items-center justify-center">
      <video
        ref={videoRef}
        src={item.src}
        className="w-full h-full object-contain"
        controls={isHost}
        playsInline
        onPlay={handleVideoPlay}
        onPause={handleVideoPause}
        onSeeked={handleVideoSeeked}
        onEnded={onEnded}
        onTimeUpdate={handleTimeUpdate}
        onError={() => setVideoError("This video could not be loaded — the URL may be unreachable or in an unsupported format.")}
        aria-label={item.title}
      />
      {videoError && (
        <p role="alert" className="absolute inset-x-3 top-3 rounded-xl border border-rose-500/30 bg-black/90 px-3 py-2 text-center text-xs text-rose-200">{videoError}</p>
      )}
      {!isHost && (
        <div className="absolute bottom-2 left-2 right-2 flex items-center justify-center gap-3 pointer-events-none">
          <div className="px-3 py-1.5 rounded-lg bg-black/70 text-xs text-gray-300">
            {isPlaying ? (
              <span className="flex items-center gap-1.5"><Play className="w-3 h-3 text-brand" /> Playing</span>
            ) : (
              <span className="flex items-center gap-1.5"><Pause className="w-3 h-3" /> Paused</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
