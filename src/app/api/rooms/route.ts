import { roomStore, RoomCodeCollisionError } from "@/server/db";
import { createRoomSchema } from "@/lib/validations";
import { generateRoomCode, generateSessionSecret } from "@/lib/crypto";
import { assertLiveKitConfigured, createLiveKitToken } from "@/server/livekit";
import { getClientLiveKitUrl } from "@/lib/livekit-url";
import { maybePurgeExpired } from "@/server/cleanup";
import { json, parseJsonBody, rateLimitGuard, validationError, internalError } from "@/server/api-helpers";

export async function POST(req: Request) {
  try {
    assertLiveKitConfigured();
    const limited = await rateLimitGuard(req, "create-room", "Too many room creation requests. Try again later.");
    if (limited) return limited;

    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = createRoomSchema.safeParse(parsedBody.body);
    if (!parsed.success) {
      return validationError(
        parsed.error.issues[0]?.message || "Please check the room details and try again.",
        parsed.error.flatten(),
      );
    }

    const { title, capacity, hostName, avatar } = parsed.data;
    const sessionSecret = generateSessionSecret();

    // Opportunistic cleanup of expired data (throttled, best-effort).
    await maybePurgeExpired();

    // Room-code collision retry: regenerate the code and try again.
    let created: Awaited<ReturnType<typeof roomStore.createRoom>> | null = null;
    for (let attempt = 0; attempt < 12 && !created; attempt++) {
      try {
        created = await roomStore.createRoom({
          roomCode: generateRoomCode(),
          title,
          capacity,
          hostName,
          hostAvatar: avatar,
          sessionSecret,
        });
      } catch (err) {
        if (!(err instanceof RoomCodeCollisionError)) throw err;
      }
    }
    if (!created) throw new Error("Could not allocate a unique room code");
    const { room, hostParticipant } = created;

    let livekitToken: string;
    try {
      livekitToken = await createLiveKitToken({
        roomCode: room.roomCode,
        participantId: hostParticipant.id,
        participantName: hostParticipant.displayName,
        isHost: true,
        avatar: hostParticipant.avatar,
        canScreenShare: hostParticipant.canScreenShare,
        isMutedByHost: hostParticipant.isMutedByHost,
        allowScreenShare: room.settings.allowScreenShare,
        allowChat: room.settings.allowChat,
      });
    } catch (tokenErr) {
      // Token creation failed after the room+host rows were committed:
      // end the room instead of leaving an orphan that blocks its code and
      // host display name until expiry.
      await roomStore.endRoom(room.id, hostParticipant.id).catch((cleanupErr) => {
        console.error("[API /rooms] orphan room cleanup failed:", cleanupErr);
      });
      throw tokenErr;
    }

    return json({
      room: {
        id: room.id,
        roomCode: room.roomCode,
        title: room.title,
        capacity: room.capacity,
        status: room.status,
        hasPassword: false,
      },
      session: {
        roomId: room.id,
        roomCode: room.roomCode,
        participantId: hostParticipant.id,
        sessionSecret,
        displayName: hostParticipant.displayName,
        avatar: hostParticipant.avatar,
        role: "host",
      },
      livekitToken,
      livekitUrl: getClientLiveKitUrl(),
    });
  } catch (error) {
    return internalError("/api/rooms", error, "Failed to create room. Please try again.");
  }
}
