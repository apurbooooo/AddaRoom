"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { Room } from "livekit-client";
import { MediaQueueItem } from "@/types";
import { projectedPlaybackTime } from "@/lib/media-sync";
import { fetchWithTimeout, isFetchTimeoutError, pollDelayMs, POLL_TIMEOUT_MS, REQUEST_TIMEOUT_MESSAGE } from "@/lib/fetch-with-timeout";

interface UseMediaQueueOptions {
  room: Room | null;
  isHost: boolean;
  localParticipantId: string;
  hostParticipantId?: string;
  roomCode: string;
  sessionSecret: string;
}
interface QueueApiItem {
  id: string;
  sourceType: "youtube" | "spotify" | "soundcloud" | "direct";
  sourceUrl: string;
  title: string;
  ownerParticipantId: string;
  addedBy?: string;
  addedByName?: string;
  avatar?: string;
  position: number;
}
interface QueueSnapshot {
  items: QueueApiItem[];
  playback: {
    currentItemId: string | null;
    playbackState: "playing" | "paused";
    positionSeconds: number;
    playbackStartedAt: string | null;
    playbackRate: number;
    version: number;
  } | null;
  serverTime?: number;
}
interface UseMediaQueueReturn {
  queue: MediaQueueItem[];
  currentIndex: number;
  isPlaying: boolean;
  currentTime: number;
  currentItem: MediaQueueItem | null;
  canControlCurrentItem: boolean;
  lastError: string | null;
  clearError: () => void;
  addItem: (item: Omit<MediaQueueItem, "id">) => Promise<boolean>;
  removeItem: (itemId: string) => void;
  play: () => void;
  pause: () => void;
  seek: (time: number) => void;
  nextItem: () => void;
  setCurrentTime: (t: number) => void;
  playItem: (index: number) => void;
}

/** Only re-sync the local playhead when it has drifted this far (seconds). */
const POSITION_DRIFT_TOLERANCE_SECONDS = 2.5;

export function useMediaQueue({
  isHost,
  localParticipantId,
  roomCode,
  sessionSecret,
}: UseMediaQueueOptions): UseMediaQueueReturn {
  const [queue, setQueue] = useState<MediaQueueItem[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTimeState] = useState(0);
  const [lastError, setLastError] = useState<string | null>(null);
  const versionRef = useRef(0);
  const stateRef = useRef({ queue, currentIndex, isPlaying, currentTime });
  stateRef.current = { queue, currentIndex, isPlaying, currentTime };
  const endpoint = `/api/rooms/${encodeURIComponent(roomCode)}/media-queue`;
  const auth = { participantId: localParticipantId, sessionSecret };

  const applySnapshot = useCallback((snapshot: QueueSnapshot) => {
    const nextQueue: MediaQueueItem[] = snapshot.items.map((item) => ({
      id: item.id,
      type: item.sourceType === "direct" ? "url" : item.sourceType,
      title: item.title,
      src: item.sourceUrl,
      addedBy: item.ownerParticipantId,
      addedByName: item.addedByName || item.ownerParticipantId,
    }));
    // Keep referential identity when nothing changed so polls don't
    // re-render the whole room every few seconds.
    setQueue((previous) =>
      JSON.stringify(previous) === JSON.stringify(nextQueue) ? previous : nextQueue,
    );

    const playback = snapshot.playback;
    if (!playback) {
      setCurrentIndex(0);
      setIsPlaying(false);
      setCurrentTimeState(0);
      versionRef.current = 0;
      return;
    }
    versionRef.current = playback.version;
    const index = nextQueue.findIndex((item) => item.id === playback.currentItemId);
    const nextIndex = index >= 0 ? index : 0;
    const nextPlaying = playback.playbackState === "playing";
    const projected = projectedPlaybackTime(
      playback.positionSeconds,
      nextPlaying,
      playback.playbackStartedAt ? new Date(playback.playbackStartedAt).getTime() : undefined,
      snapshot.serverTime || Date.now(),
    );

    const previous = stateRef.current;
    const itemChanged = previous.currentIndex !== nextIndex;
    const playStateChanged = previous.isPlaying !== nextPlaying;
    setCurrentIndex(nextIndex);
    setIsPlaying(nextPlaying);
    // Don't fight local playback: while playing the same item, only correct
    // the playhead on real drift (seek/restart by the controller), not on
    // every poll's projection jitter.
    if (
      itemChanged ||
      playStateChanged ||
      !nextPlaying ||
      Math.abs(previous.currentTime - projected) > POSITION_DRIFT_TOLERANCE_SECONDS
    ) {
      setCurrentTimeState(projected);
    }
  }, []);

  // In-flight guard + failure count: during a backend stall polls must
  // neither pile up (one request per participant every 4s, each hanging)
  // nor hammer the recovering server — cadence backs off instead.
  const refreshInFlightRef = useRef(false);
  const refreshFailuresRef = useRef(0);
  const refresh = useCallback(async (): Promise<boolean> => {
    if (refreshInFlightRef.current) return refreshFailuresRef.current === 0;
    refreshInFlightRef.current = true;
    try {
      const response = await fetchWithTimeout(
        endpoint,
        {
          cache: "no-store",
          headers: {
            "x-addaroom-participant-id": localParticipantId,
            "x-addaroom-session-secret": sessionSecret,
          },
        },
        POLL_TIMEOUT_MS,
      );
      if (!response.ok) {
        refreshFailuresRef.current += 1;
        return false;
      }
      applySnapshot((await response.json()) as QueueSnapshot);
      refreshFailuresRef.current = 0;
      return true;
    } catch (error) {
      refreshFailuresRef.current += 1;
      console.warn("[useMediaQueue] authoritative refresh failed", error);
      return false;
    } finally {
      refreshInFlightRef.current = false;
    }
  }, [applySnapshot, endpoint, localParticipantId, sessionSecret]);

  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    const schedule = () => {
      timer = window.setTimeout(() => void tick(), pollDelayMs(refreshFailuresRef.current));
    };
    const tick = async () => {
      if (cancelled) return;
      if (document.visibilityState === "visible") await refresh();
      if (!cancelled) schedule();
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [refresh]);

  const canControl = useCallback(
    (item: MediaQueueItem | undefined) =>
      !!item && (item.addedBy === localParticipantId || isHost),
    [isHost, localParticipantId],
  );

  const writePlayback = useCallback(
    async (
      action: "play" | "pause" | "seek" | "restart" | "ended",
      position: number,
      itemId = stateRef.current.queue[stateRef.current.currentIndex]?.id ?? null,
    ) => {
      const item = stateRef.current.queue.find((candidate) => candidate.id === itemId);
      if (item && !canControl(item)) return;
      try {
        const response = await fetchWithTimeout(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...auth,
            action,
            currentItemId: itemId,
            positionSeconds: Math.max(0, position),
            // Server contract: expectedVersion is required (optimistic lock).
            expectedVersion: versionRef.current,
          }),
        });
        if (response.ok) {
          const data = await response.json();
          if (typeof data?.playback?.version === "number") {
            versionRef.current = data.playback.version;
          }
          setLastError(null);
          await refresh();
        } else if (response.status === 409) {
          setLastError("Playback changed by someone else; resynced to the latest state.");
          await refresh();
        } else {
          setLastError("Could not update playback. Try again.");
          await refresh();
        }
      } catch {
        setLastError("Could not update playback. Check your connection.");
        await refresh();
      }
    },
    // auth is rebuilt each render from stable ids; endpoint/refresh cover it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [endpoint, canControl, refresh, localParticipantId, sessionSecret],
  );

  // Dedupe identical adds while one is in flight: a slow response used to
  // look like "nothing happened", inviting a second submit of the same link.
  const addInFlightRef = useRef(new Set<string>());
  const addItem = useCallback(
    async (item: Omit<MediaQueueItem, "id">): Promise<boolean> => {
      const sourceType = item.type === "url" || item.type === "file" ? "direct" : item.type;
      const dedupeKey = `${sourceType}:${item.src}`;
      if (addInFlightRef.current.has(dedupeKey)) return false;
      addInFlightRef.current.add(dedupeKey);
      try {
        const response = await fetchWithTimeout(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...auth,
            action: "add",
            sourceType,
            sourceUrl: item.src,
            title: item.title,
          }),
        });
        if (response.ok) {
          setLastError(null);
          await refresh();
          return true;
        }
        const data = await response.json().catch(() => null);
        // API errors are { error: "SOME_CODE", code, message } — show the
        // human message, never the raw code (users saw "INVALID_MEDIA_SOURCE").
        setLastError(
          typeof data?.message === "string" && data.message
            ? data.message
            : "Could not add that media to the queue. Check the link and try again.",
        );
        return false;
      } catch (error) {
        setLastError(
          isFetchTimeoutError(error)
            ? REQUEST_TIMEOUT_MESSAGE
            : "Could not add that media. Check your connection.",
        );
        return false;
      } finally {
        addInFlightRef.current.delete(dedupeKey);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [endpoint, refresh, sessionSecret, localParticipantId],
  );

  const removeItem = useCallback(
    async (itemId: string) => {
      const item = stateRef.current.queue.find((candidate) => candidate.id === itemId);
      if (!item || !canControl(item)) return;
      try {
        const response = await fetchWithTimeout(`${endpoint}/${encodeURIComponent(itemId)}`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(auth),
        });
        if (!response.ok) setLastError("Could not remove that item from the queue.");
        else setLastError(null);
      } catch {
        setLastError("Could not remove that item. Check your connection.");
      } finally {
        await refresh();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [endpoint, canControl, refresh, localParticipantId, sessionSecret],
  );

  const play = useCallback(() => {
    const item = stateRef.current.queue[stateRef.current.currentIndex];
    if (!canControl(item)) return;
    setIsPlaying(true);
    void writePlayback("play", stateRef.current.currentTime);
  }, [canControl, writePlayback]);

  const pause = useCallback(() => {
    const item = stateRef.current.queue[stateRef.current.currentIndex];
    if (!canControl(item)) return;
    setIsPlaying(false);
    void writePlayback("pause", stateRef.current.currentTime);
  }, [canControl, writePlayback]);

  const seek = useCallback(
    (time: number) => {
      const item = stateRef.current.queue[stateRef.current.currentIndex];
      if (!canControl(item)) return;
      setCurrentTimeState(time);
      void writePlayback("seek", time);
    },
    [canControl, writePlayback],
  );

  // Player progress callbacks fire ~4x/sec; only publish whole-second-ish
  // changes so the room does not re-render on every tick.
  const updateCurrentTime = useCallback((time: number) => {
    setCurrentTimeState((previous) => (Math.abs(previous - time) >= 0.5 ? time : previous));
  }, []);

  const nextItem = useCallback(() => {
    const next = stateRef.current.currentIndex + 1;
    const item = stateRef.current.queue[next];
    if (!item || !canControl(item)) return;
    setCurrentIndex(next);
    setCurrentTimeState(0);
    setIsPlaying(true);
    void writePlayback("play", 0, item.id);
  }, [canControl, writePlayback]);

  const playItem = useCallback(
    (index: number) => {
      const item = stateRef.current.queue[index];
      if (!canControl(item)) return;
      setCurrentIndex(index);
      setCurrentTimeState(0);
      setIsPlaying(true);
      void writePlayback("play", 0, item.id);
    },
    [canControl, writePlayback],
  );

  const clearError = useCallback(() => setLastError(null), []);

  const currentItem = queue[currentIndex] ?? null;
  return {
    queue,
    currentIndex,
    isPlaying,
    currentTime,
    currentItem,
    canControlCurrentItem: canControl(currentItem ?? undefined),
    lastError,
    clearError,
    addItem,
    removeItem,
    play,
    pause,
    seek,
    nextItem,
    setCurrentTime: updateCurrentTime,
    playItem,
  };
}
