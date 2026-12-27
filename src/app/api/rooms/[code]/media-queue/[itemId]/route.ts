import { mediaQueueStore, QueueItemNotFoundError } from "@/server/db/media-queue-store";
import { sessionAuthSchema } from "@/lib/validations";
import { canRemoveQueueItem } from "@/server/db/media-queue-authorization";
import {
  json, apiError, parseJsonBody, rateLimitGuard, resolveRoom,
  authenticateParticipant, validationError, internalError,
} from "@/server/api-helpers";

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ code: string; itemId: string }> }
) {
  try {
    const limited = await rateLimitGuard(req, "media-queue-write", "Too many queue commands. Try again shortly.");
    if (limited) return limited;
    const { code, itemId } = await params;
    if (itemId.length > 64) {
      return apiError("QUEUE_ITEM_NOT_FOUND", "Media queue item not found", 404);
    }
    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = sessionAuthSchema.safeParse(parsedBody.body);
    if (!parsed.success) return validationError("Invalid session credentials");

    const resolved = await resolveRoom(code);
    if ("response" in resolved) return resolved.response;
    const { room } = resolved;
    const auth = await authenticateParticipant(room, parsed.data.participantId, parsed.data.sessionSecret);
    if ("response" in auth) return auth.response;

    const snapshot = await mediaQueueStore.getSnapshot(room.roomCode);
    const item = snapshot.items.find((candidate) => candidate.id === itemId);
    if (!item) return apiError("QUEUE_ITEM_NOT_FOUND", "Media queue item not found", 404);
    if (!canRemoveQueueItem(auth.participant, item.ownerParticipantId)) {
      return apiError("FORBIDDEN", "Only the item owner or host can remove this item", 403);
    }
    try {
      await mediaQueueStore.removeItem(room.roomCode, itemId);
    } catch (error) {
      if (error instanceof QueueItemNotFoundError) {
        return apiError("QUEUE_ITEM_NOT_FOUND", "Media queue item not found", 404);
      }
      throw error;
    }
    return json({ success: true });
  } catch (error) {
    return internalError("/api/rooms/[code]/media-queue/[itemId] DELETE", error, "Failed to remove media queue item");
  }
}
