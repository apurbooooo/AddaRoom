"use client";

import React, { useEffect, useRef, useState } from "react";
import { Tv, Plus, Maximize2, Minimize2 } from "lucide-react";
import { fullscreenStrategy } from "@/lib/mobile-support";
import { MediaQueueItem } from "@/types";
import { MediaPlayer } from "./media-player";

interface MediaStageProps {
  currentItem: MediaQueueItem | null;
  isPlaying: boolean;
  currentTime: number;
  isHost: boolean;
  canAddMedia?: boolean;
  onPlay: () => void;
  onPause: () => void;
  onSeek: (time: number) => void;
  onEnded: () => void;
  onOpenAddMedia: () => void;
  onTimeUpdate?: (time: number) => void;
}

export function MediaStage({
  currentItem,
  isPlaying,
  currentTime,
  isHost,
  canAddMedia = true,
  onPlay,
  onPause,
  onSeek,
  onEnded,
  onOpenAddMedia,
  onTimeUpdate,
}: MediaStageProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isPseudoFullscreen, setIsPseudoFullscreen] = useState(false);
  const isFullscreen = isNativeFullscreen || isPseudoFullscreen;

  useEffect(() => {
    const onChange = () => setIsNativeFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  useEffect(() => {
    if (!isPseudoFullscreen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIsPseudoFullscreen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKey);
    };
  }, [isPseudoFullscreen]);

  const toggleFullscreen = async () => {
    if (isPseudoFullscreen) { setIsPseudoFullscreen(false); return; }
    if (document.fullscreenElement) {
      try { await document.exitFullscreen(); } catch { /* already out */ }
      setIsNativeFullscreen(false);
      return;
    }
    const container = containerRef.current;
    if (fullscreenStrategy(!!container && typeof container.requestFullscreen === "function") === "native" && container) {
      try {
        await container.requestFullscreen();
        setIsNativeFullscreen(true);
        return;
      } catch { /* fall through to pseudo (iOS) */ }
    }
    setIsPseudoFullscreen(true);
  };

  if (!currentItem) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-4 text-center p-6">
        <div className="p-5 rounded-2xl bg-[#1a1a1a] border border-[#2a2a2a]">
          <Tv className="w-10 h-10 text-gray-300" />
        </div>
        <div>
          <p className="text-sm font-semibold text-gray-300">No media playing</p>
          <p className="text-xs text-gray-300 mt-1">
            {isHost ? "Add a YouTube video or media URL to start watching together" : "Ask the host to add media"}
          </p>
        </div>
        {canAddMedia && (
          <button
            onClick={onOpenAddMedia}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand hover:bg-cyan-300 text-black font-bold text-sm shadow-lg shadow-brand/25 transition-all min-h-[44px]"
          >
            <Plus className="w-4 h-4" />
            Add to Queue
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`relative w-full h-full bg-black ${isPseudoFullscreen ? "screen-share-pseudo-fullscreen" : isNativeFullscreen ? "screen-share-fullscreen" : ""}`}
    >
      <MediaPlayer
        item={currentItem}
        isPlaying={isPlaying}
        currentTime={currentTime}
        isHost={isHost}
        onPlay={onPlay}
        onPause={onPause}
        onSeek={onSeek}
        onEnded={onEnded}
        onTimeUpdate={onTimeUpdate}
      />
      <button
        type="button"
        onClick={toggleFullscreen}
        className="absolute right-[max(0.75rem,env(safe-area-inset-right,0px))] top-[calc(0.75rem+env(safe-area-inset-top,0px))] z-50 flex min-h-11 items-center gap-1.5 rounded-xl border border-white/15 bg-black/85 px-3 py-2 text-xs font-semibold text-white shadow-lg backdrop-blur-md"
        aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
      >
        {isFullscreen ? <Minimize2 className="h-4 w-4" aria-hidden /> : <Maximize2 className="h-4 w-4" aria-hidden />}
        {isFullscreen ? "Exit" : "Fullscreen"}
      </button>
    </div>
  );
}
