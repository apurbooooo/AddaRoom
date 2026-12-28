import { movieStreamSchema } from "@/lib/validations";
import {
  createMovieIngress,
  deleteMovieIngress,
  describeIngressError,
  getMovieIngressStatus,
} from "@/server/livekit";
import {
  json, apiError, parseJsonBody, rateLimitGuard, resolveRoom,
  authenticateParticipant, validationError, internalError,
} from "@/server/api-helpers";

/**
 * Host-only movie-stream (LiveKit RTMP ingress) control.
 * - create: replaces any existing ingress for the room and returns the
 *   RTMP URL + stream key. The key is a secret: it goes only to the
 *   authenticated host in this response body — never in a URL, never logged.
 * - stop: deletes the ingress, which also revokes the stream key.
 * - status: waiting/streaming/error/none, without the key.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ code: string }> },
) {
  try {
    const limited = await rateLimitGuard(req, "movie-stream");
    if (limited) return limited;
    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = movieStreamSchema.safeParse(parsedBody.body);
    if (!parsed.success) return validationError("Invalid request data");

    const { code } = await params;
    const resolved = await resolveRoom(code);
    if ("response" in resolved) return resolved.response;
    const { room } = resolved;

    const auth = await authenticateParticipant(
      room,
      parsed.data.participantId,
      parsed.data.sessionSecret,
      {
        hostOnly: true,
        hostMessage: "Only the room host can stream a movie file",
      },
    );
    if ("response" in auth) return auth.response;

    if (room.status === "ended") {
      return apiError("ROOM_ENDED", "This room has ended.", 410);
    }
    if (room.expiresAt.getTime() <= Date.now()) {
      return apiError("ROOM_EXPIRED", "This room has expired.", 410);
    }

    // Re-verify host immediately before minting/revoking a stream key:
    // ingress creation is not a DB transaction, so shrink the TOCTOU window
    // between route auth and the LiveKit call (a just-demoted host must not
    // be able to create a fresh key).
    if (parsed.data.action !== "status") {
      const recheck = await authenticateParticipant(
        room,
        parsed.data.participantId,
        parsed.data.sessionSecret,
        { hostOnly: true, hostMessage: "Only the room host can stream a movie file" },
      );
      if ("response" in recheck) return recheck.response;
    }

    try {
      switch (parsed.data.action) {
        case "create": {
          const created = await createMovieIngress(room.roomCode);
          return json({
            success: true,
            status: "waiting",
            ingressId: created.ingressId,
            rtmpUrl: created.rtmpUrl,
            streamKey: created.streamKey,
          });
        }
        case "stop": {
          const stopped = await deleteMovieIngress(room.roomCode);
          return json({ success: true, status: "none", stopped });
        }
        case "status": {
          const { status, error } = await getMovieIngressStatus(room.roomCode);
          return json({ success: true, status, ...(error ? { streamError: error } : {}) });
        }
      }
    } catch (err) {
      // Log the message only — ingress errors must never carry the key,
      // and describeIngressError returns a fixed human message.
      console.error(
        "[API /movie-stream] ingress operation failed:",
        err instanceof Error ? err.message : "unknown error",
      );
      const described = describeIngressError(err);
      return apiError(described.code, described.message, described.status);
    }
  } catch (error) {
    return internalError("/api/rooms/[code]/movie-stream", error, "Failed to control the movie stream");
  }
}
