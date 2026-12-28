"use client";

import { useCallback, useEffect, useState } from "react";
import { Room, RoomEvent } from "livekit-client";
import { soundManager } from "@/lib/sound-effects";

/**
 * Manages audio playback state for iOS Safari and other browsers that block
 * autoplay. Provides a user-gesture handler to call room.startAudio().
 */
export function useAudioPlayback(room: Room | undefined) {
  const [canPlayAudio, setCanPlayAudio] = useState(true);

  useEffect(() => {
    if (!room) return;

    // Set initial state
    setCanPlayAudio(room.canPlaybackAudio);

    const handleAudioPlaybackChanged = () => {
      setCanPlayAudio(room.canPlaybackAudio);
    };

    room.on(RoomEvent.AudioPlaybackStatusChanged, handleAudioPlaybackChanged);

    return () => {
      room.off(RoomEvent.AudioPlaybackStatusChanged, handleAudioPlaybackChanged);
    };
  }, [room]);

  /**
   * Must be called from a user gesture (click/tap) handler.
   * Unlocks audio playback on iOS Safari.
   */
  const startAudio = useCallback(async (): Promise<boolean> => {
    if (!room) return false;
    try {
      await room.startAudio();
      soundManager.unlock();
      setCanPlayAudio(room.canPlaybackAudio);
      return room.canPlaybackAudio;
    } catch (err) {
      console.warn("[AudioPlayback] Failed to start audio:", err);
      setCanPlayAudio(false);
      return false;
    }
  }, [room]);

  // Any user gesture anywhere in the room retries playback: iOS can
  // block the share-audio element even when canPlaybackAudio looks fine,
  // and sound must start without needing a zoom/fullscreen tap first.
  useEffect(() => {
    if (!room) return;
    const unlock = () => {
      void startAudio();
    };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, [room, startAudio]);

  return { canPlayAudio, startAudio };
}
