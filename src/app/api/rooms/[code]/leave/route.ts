import { roomStore } from "@/server/db";
import { sessionAuthSchema } from "@/lib/validations";
import { revokeLiveKitParticipant, notifyLiveKitHostTransferred } from "@/server/livekit";
import {
  json, parseJsonBody, rateLimitGuard, resolveRoom, authenticateParticipant,
  validationError, internalError,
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

    const auth = await authenticateParticipant(room, parsed.data.participantId, parsed.data.sessionSecret);
    if ("response" in auth) return auth.response;

    // DB leave first (incl. host promotion, also in locked rooms) so the
    // leave always sticks; then disconnect + revoke the LiveKit token so
    // the unexpired JWT cannot reconnect directly, bypassing join checks.
    const result = await roomStore.leaveRoom(auth.participant.id);

    let livekitRevoked = true;
    try {
      await revokeLiveKitParticipant(room.roomCode, auth.participant.id);
    } catch (err) {
      livekitRevoked = false;
      console.error("[API /leave] LiveKit revoke failed:", err instanceof Error ? err.message : err);
    }
    if (result.promotedParticipantId) {
      await notifyLiveKitHostTransferred(room.roomCode, result.promotedParticipantId);
    }

    return json({
      success: true,
      message: "Left room successfully",
      promotedParticipantId: result.promotedParticipantId,
      livekitRevoked,
    });
  } catch (error) {
    return internalError("/api/rooms/[code]/leave", error, "Failed to leave room");
  }
}
