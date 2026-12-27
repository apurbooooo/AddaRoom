import { roomStore, RoomEndedError } from "@/server/db";
import { sessionAuthSchema } from "@/lib/validations";
import { closeLiveKitRoom, deleteMovieIngressBestEffort } from "@/server/livekit";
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
    const parsed = sessionAuthSchema.safeParse(parsedBody.body);
    if (!parsed.success) return validationError("Invalid credentials");

    const { code } = await params;
    const resolved = await resolveRoom(code);
    if ("response" in resolved) return resolved.response;
    const { room } = resolved;

    const auth = await authenticateParticipant(room, parsed.data.participantId, parsed.data.sessionSecret, {
      hostOnly: true,
      hostMessage: "Only the room host can end the room",
    });
    if ("response" in auth) return auth.response;

    // Close the LiveKit room FIRST and surface failure: previously the
    // error was swallowed, the DB said "ended", and a still-valid token
    // could recreate/join the LiveKit room. On failure the room stays
    // active so the host can retry.
    // Revoke any movie-stream ingress first (best-effort): deleting the
    // LiveKit room alone would leave the RTMP stream key usable.
    await deleteMovieIngressBestEffort(room.roomCode);

    try {
      await closeLiveKitRoom(room.roomCode);
    } catch (err) {
      console.error("[API /end] closeLiveKitRoom failed:", err instanceof Error ? err.message : err);
      return apiError(
        "LIVEKIT_CLOSE_FAILED",
        "Could not close the media room. The room is still active — please try again.",
        502,
      );
    }

    try {
      await roomStore.endRoom(room.id);
    } catch (err) {
      if (err instanceof RoomEndedError) {
        return apiError("ROOM_ENDED", "This room has already ended.", 410);
      }
      throw err;
    }

    return json({ success: true, message: "Room ended" });
  } catch (error) {
    return internalError("/api/rooms/[code]/end", error, "Failed to end room");
  }
}
