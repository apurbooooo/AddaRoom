import { sessionAuthSchema } from "@/lib/validations";
import { createLiveKitToken } from "@/server/livekit";
import { getClientLiveKitUrl } from "@/lib/livekit-url";
import {
  json, apiError, parseJsonBody, rateLimitGuard, resolveRoom,
  authenticateParticipant, serializeParticipant, validationError, internalError,
} from "@/server/api-helpers";

/**
 * Resume a session: exchange participantId + sessionSecret for a fresh
 * LiveKit token. The session secret is NOT echoed back — the client
 * already has it; returning it only widened exposure (logs/proxies).
 * Response: { room, participant, livekitToken, livekitUrl }.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ code: string }> }
) {
  try {
    const limited = await rateLimitGuard(req, "session", "Too many session requests. Try again later.");
    if (limited) return limited;
    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = sessionAuthSchema.safeParse(parsedBody.body);
    if (!parsed.success) return validationError("Invalid session credentials");

    const { code } = await params;
    const resolved = await resolveRoom(code);
    if ("response" in resolved) return resolved.response;
    const { room } = resolved;

    if (room.status === "ended") {
      return apiError("ROOM_ENDED", "This room has ended.", 410);
    }
    if (room.expiresAt.getTime() <= Date.now()) {
      return apiError("ROOM_EXPIRED", "This room has expired.", 410);
    }

    const auth = await authenticateParticipant(room, parsed.data.participantId, parsed.data.sessionSecret);
    if ("response" in auth) return auth.response;
    const { participant } = auth;

    const livekitToken = await createLiveKitToken({
      roomCode: room.roomCode,
      participantId: participant.id,
      participantName: participant.displayName,
      isHost: participant.role === "host",
      avatar: participant.avatar,
      canScreenShare: participant.canScreenShare,
      isMutedByHost: participant.isMutedByHost,
      allowScreenShare: room.settings.allowScreenShare,
      allowChat: room.settings.allowChat,
    });

    return json({
      room: {
        id: room.id,
        roomCode: room.roomCode,
        title: room.title,
        capacity: room.capacity,
        status: room.status,
        hasPassword: !!room.roomPasswordHash,
        hostParticipantId: room.hostParticipantId,
      },
      participant: serializeParticipant(participant),
      livekitToken,
      livekitUrl: getClientLiveKitUrl(),
    });
  } catch (error) {
    return internalError("/api/rooms/[code]/session", error, "Failed to resume session");
  }
}
