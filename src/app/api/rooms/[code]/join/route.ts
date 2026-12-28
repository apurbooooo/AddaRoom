import {
  roomStore, RoomFullError, RoomLockedError, RoomEndedError,
  RoomPasswordError, DuplicateDisplayNameError,
} from "@/server/db";
import { joinRoomWithPasswordSchema } from "@/lib/validations";
import { generateSessionSecret } from "@/lib/crypto";
import { assertLiveKitConfigured, createLiveKitToken } from "@/server/livekit";
import { checkRoomJoinAttemptLimit, recordRoomJoinFailure } from "@/server/rate-limit";
import { getClientLiveKitUrl } from "@/lib/livekit-url";
import {
  json, apiError, roomNotFound, parseRoomCodeParam, parseJsonBody,
  rateLimitGuard, rateLimitedResponse, validationError, internalError,
} from "@/server/api-helpers";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ code: string }> }
) {
  try {
    assertLiveKitConfigured();
    const limited = await rateLimitGuard(req, "join-room", "Too many join requests. Try again later.");
    if (limited) return limited;

    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = joinRoomWithPasswordSchema.safeParse(parsedBody.body);
    if (!parsed.success) {
      return validationError(
        parsed.error.issues[0]?.message || "Please check your details and try again.",
        parsed.error.flatten(),
      );
    }

    const { code } = await params;
    const normalized = parseRoomCodeParam(code);
    if (!normalized) return roomNotFound();
    const room = await roomStore.getRoomByCode(normalized);
    if (!room) return roomNotFound();

    // Password-guessing caps before any bcrypt work — only for rooms that
    // actually have a password, and only failures count toward the
    // per-room cap, so legitimate joins cannot be locked out by an
    // attacker burning attempts (see rate-limit.ts).
    if (room.roomPasswordHash) {
      const joinLimit = await checkRoomJoinAttemptLimit(req, room.roomCode);
      if (!joinLimit.allowed) {
        return rateLimitedResponse(
          "Too many join attempts for this room. Try again later.",
          joinLimit.retryAfterSeconds,
        );
      }
    }

    const { displayName, avatar, password } = parsed.data;
    const sessionSecret = generateSessionSecret();

    try {
      // Password is verified in the store after locked/full/duplicate
      // checks, outside the room-row lock; the join transaction re-checks
      // everything (including that the hash did not change) before insert.
      const { room: joinedRoom, participant } = await roomStore.joinRoom(room.id, {
        displayName,
        avatar,
        sessionSecret,
        password,
      });

      let livekitToken: string;
      try {
        livekitToken = await createLiveKitToken({
          roomCode: joinedRoom.roomCode,
          participantId: participant.id,
          participantName: participant.displayName,
          isHost: participant.role === "host",
          avatar: participant.avatar,
          canScreenShare: participant.canScreenShare,
          isMutedByHost: participant.isMutedByHost,
          allowScreenShare: joinedRoom.settings.allowScreenShare,
          allowChat: joinedRoom.settings.allowChat,
        });
      } catch (tokenErr) {
        // Participant row committed but no token: remove the participant
        // instead of leaving an orphan holding a capacity slot and the
        // display name until expiry.
        await roomStore.leaveRoom(participant.id).catch((cleanupErr) => {
          console.error("[API /join] orphan participant cleanup failed:", cleanupErr);
        });
        throw tokenErr;
      }

      return json({
        room: {
          id: joinedRoom.id,
          roomCode: joinedRoom.roomCode,
          title: joinedRoom.title,
          capacity: joinedRoom.capacity,
          status: joinedRoom.status,
          hasPassword: !!joinedRoom.roomPasswordHash,
        },
        session: {
          roomId: joinedRoom.id,
          roomCode: joinedRoom.roomCode,
          participantId: participant.id,
          sessionSecret,
          displayName: participant.displayName,
          avatar: participant.avatar,
          role: participant.role,
        },
        livekitToken,
        livekitUrl: getClientLiveKitUrl(),
      });
    } catch (joinErr) {
      if (joinErr instanceof RoomPasswordError) {
        // Only failures consume the per-room guessing budget.
        await recordRoomJoinFailure(room.roomCode).catch(() => undefined);
        return apiError(joinErr.code, joinErr.message, 403);
      }
      if (joinErr instanceof DuplicateDisplayNameError) {
        return apiError("DUPLICATE_DISPLAY_NAME", joinErr.message, 409);
      }
      if (joinErr instanceof RoomFullError) {
        return apiError("ROOM_FULL", "Room is at maximum capacity", 409);
      }
      if (joinErr instanceof RoomLockedError) {
        return apiError("ROOM_LOCKED", "This room is currently locked by the host.", 403);
      }
      if (joinErr instanceof RoomEndedError) {
        return apiError("ROOM_ENDED", "This room has already ended.", 410);
      }
      throw joinErr;
    }
  } catch (error) {
    return internalError("/api/rooms/[code]/join", error, "Failed to join room");
  }
}
