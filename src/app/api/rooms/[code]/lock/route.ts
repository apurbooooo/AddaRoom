import { roomStore, RoomEndedError } from "@/server/db";
import { lockRoomSchema } from "@/lib/validations";
import {
  json, apiError, parseJsonBody, rateLimitGuard, resolveRoom,
  authenticateParticipant, validationError, internalError,
} from "@/server/api-helpers";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ code: string }> }
) {
  try {
    const limited = await rateLimitGuard(req, "room-mutate");
    if (limited) return limited;
    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = lockRoomSchema.safeParse(parsedBody.body);
    if (!parsed.success) return validationError("Invalid request data");

    const { code } = await params;
    const resolved = await resolveRoom(code);
    if ("response" in resolved) return resolved.response;
    const { room } = resolved;

    const auth = await authenticateParticipant(room, parsed.data.participantId, parsed.data.sessionSecret, {
      hostOnly: true,
      hostMessage: "Only the room host can lock or unlock the room",
    });
    if ("response" in auth) return auth.response;

    try {
      const updated = await roomStore.updateRoomLock(room.id, parsed.data.locked);
      return json({
        success: true,
        status: updated.status,
        message: parsed.data.locked ? "Room locked" : "Room unlocked",
      });
    } catch (err) {
      if (err instanceof RoomEndedError) return apiError("ROOM_ENDED", "This room has ended.", 410);
      throw err;
    }
  } catch (error) {
    return internalError("/api/rooms/[code]/lock", error, "Failed to update room lock");
  }
}
