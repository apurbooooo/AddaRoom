import { roomStore } from "@/server/db";
import {
  json, apiError, roomNotFound, parseRoomCodeParam, rateLimitGuard, internalError,
} from "@/server/api-helpers";

/**
 * Public, unauthenticated room lookup. Returns ONLY the minimal fields a
 * join page needs — no roster, no participant IDs, no host name (those
 * were previously disclosed for locked/password rooms too).
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ code: string }> }
) {
  try {
    const limited = await rateLimitGuard(req, "room-read", "Too many room lookups. Try again later.");
    if (limited) return limited;

    const { code } = await params;
    const normalized = parseRoomCodeParam(code);
    if (!normalized) return roomNotFound();

    const room = await roomStore.getRoomByCode(normalized);
    if (!room) return roomNotFound();
    if (room.status === "ended") {
      return apiError("ROOM_ENDED", "This room has ended.", 410);
    }
    if (room.expiresAt.getTime() <= Date.now()) {
      return apiError("ROOM_EXPIRED", "This room has expired.", 410);
    }

    const participants = await roomStore.getActiveParticipants(room.id);

    return json({
      room: {
        code: room.roomCode,
        title: room.title,
        status: room.status,
        capacity: room.capacity,
        hasPassword: !!room.roomPasswordHash,
        participantCount: participants.length,
        createdAt: room.createdAt.toISOString(),
        expiresAt: room.expiresAt.toISOString(),
      },
    });
  } catch (error) {
    return internalError("/api/rooms/[code]", error, "Failed to fetch room details");
  }
}
