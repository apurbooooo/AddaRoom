export interface RoomToast {
  id: string;
  kind: "success" | "error" | "info";
  text: string;
  /**
   * Toasts sharing a key replace each other immediately instead of
   * stacking or queueing. Host-action feedback (pending, success and
   * error) all share one key so the visible banner can never lag behind
   * the room status it describes.
   */
  key?: string;
}

export const MAX_VISIBLE_ROOM_TOASTS = 4;

/**
 * Insert `toast`, synchronously evicting any previous toast with the same
 * key (and the oldest toasts beyond the visible cap). Returns the next
 * list plus the evicted toasts so the caller can cancel their timers.
 */
export function upsertRoomToast(
  previous: RoomToast[],
  toast: RoomToast,
  maxVisible: number = MAX_VISIBLE_ROOM_TOASTS,
): { next: RoomToast[]; evicted: RoomToast[] } {
  const withoutSameKey = toast.key
    ? previous.filter((item) => item.key !== toast.key)
    : [...previous];
  const evictedByKey = toast.key
    ? previous.filter((item) => item.key === toast.key)
    : [];
  const combined = [...withoutSameKey, toast];
  const overflow = Math.max(0, combined.length - Math.max(1, maxVisible));
  return {
    next: combined.slice(overflow),
    evicted: [...evictedByKey, ...combined.slice(0, overflow)],
  };
}

export function removeRoomToast(
  previous: RoomToast[],
  id: string,
): { next: RoomToast[]; evicted: RoomToast[] } {
  return {
    next: previous.filter((item) => item.id !== id),
    evicted: previous.filter((item) => item.id === id),
  };
}
