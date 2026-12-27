import { roomStore, RoomEndedError } from "@/server/db";
import { updateTitleSchema } from "@/lib/validations";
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
    const parsed = updateTitleSchema.safeParse(parsedBody.body);
    if (!parsed.success) {
      return validationError(parsed.error.issues[0]?.message || "Invalid title input");
    }

    const { code } = await params;
    const resolved = await resolveRoom(code);
    if ("response" in resolved) return resolved.response;
    const { room } = resolved;

    const auth = await authenticateParticipant(room, parsed.data.participantId, parsed.data.sessionSecret, {
      hostOnly: true,
      hostMessage: "Only the room host can change the title",
    });
    if ("response" in auth) return auth.response;

    try {
      const updated = await roomStore.updateRoomTitle(room.id, parsed.data.title);
      return json({ success: true, title: updated.title });
    } catch (err) {
      if (err instanceof RoomEndedError) return apiError("ROOM_ENDED", "This room has ended.", 410);
      throw err;
    }
  } catch (error) {
    return internalError("/api/rooms/[code]/title", error, "Failed to update room title");
  }
}
