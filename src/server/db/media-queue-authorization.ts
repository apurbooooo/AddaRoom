export interface QueueActor {
  id: string;
  role: "host" | "member";
  roomId: string;
  leftAt: Date | null;
}

export function canControlQueueItem(actor: QueueActor, ownerParticipantId: string): boolean {
  return actor.role === "host" || actor.id === ownerParticipantId;
}

export function canRemoveQueueItem(actor: QueueActor, ownerParticipantId: string): boolean {
  return canControlQueueItem(actor, ownerParticipantId);
}

/**
 * Playback control: only the host or the owner of the CURRENT item.
 * Owning some other queued item does not grant control (that previously
 * let any item owner hijack playback to their own item). When nothing is
 * current, only the host may start playback.
 */
export function canControlPlayback(
  actor: QueueActor,
  currentItemOwnerId: string | null,
): boolean {
  if (actor.role === "host") return true;
  return currentItemOwnerId !== null && actor.id === currentItemOwnerId;
}

export function isActiveRoomParticipant(actor: QueueActor, roomId: string, now = Date.now()): boolean {
  return actor.roomId === roomId && actor.leftAt === null && Number.isFinite(now);
}
