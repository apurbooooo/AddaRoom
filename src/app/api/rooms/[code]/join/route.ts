import {
  roomStore, RoomFullError, RoomLockedError, RoomEndedError,
  RoomPasswordError, DuplicateDisplayNameError,
} from "@/server/db";
import { joinRoomWithPasswordSchema } from "@/lib/validations";
import { generateSessionSecret } from "@/lib/crypto";
import { assertLiveKitConfigured, createLiveKitToken } from "@/server/livekit";
import { checkRoomJoinAttemptLimit } from "@/server/rate-limit";
import { getClientLiveKitUrl } from "@/lib/livekit-url";
import {
  json, apiError, roomNotFound, parseRoomCodeParam, parseJsonBody,
  rateLimitGuard, validationError, internalError,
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

    // Per-room attempt cap (all IPs) before any bcrypt work.
    if (!(await checkRoomJoinAttemptLimit(room.roomCode))) {
      return json(
        { error: "RATE_LIMITED", code: "RATE_LIMITED", message: "Too many join attempts for this room. Try again later." },
        429,
        { "Retry-After": "900" },
      );
    }

    const { displayName, avatar, password } = parsed.data;
    const sessionSecret = generateSessionSecret();

    try {
      // Password is verified inside the store's join transaction/lock,
      // after locked/full/duplicate-name checks.
      const { room: joinedRoom, participant } = await roomStore.joinRoom(room.id, {
        displayName,
        avatar,
        sessionSecret,
        password,
      });

      const livekitToken = await createLiveKitToken({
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
