import { roomStore, RoomEndedError } from "@/server/db";
import { moderateRoomSchema } from "@/lib/validations";
import {
  createLiveKitToken, revokeLiveKitParticipant, notifyLiveKitParticipantKicked,
  notifyLiveKitHostTransferred, setLiveKitParticipantHostPermissions,
} from "@/server/livekit";
import { getClientLiveKitUrl } from "@/lib/livekit-url";
import {
  json, apiError, parseJsonBody, rateLimitGuard, resolveRoom,
  authenticateParticipant, serializeParticipant, validationError, internalError,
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
    const parsed = moderateRoomSchema.safeParse(parsedBody.body);
    if (!parsed.success) {
      return validationError(parsed.error.issues[0]?.message || "Invalid moderation command");
    }

    const { code } = await params;
    const resolved = await resolveRoom(code);
    if ("response" in resolved) return resolved.response;
    const { room } = resolved;

    const { action, targetParticipantId, canScreenShare, muted } = parsed.data;
    const auth = await authenticateParticipant(room, parsed.data.participantId, parsed.data.sessionSecret, {
      hostOnly: true,
      hostMessage: "Only the room host can moderate the room",
    });
    if ("response" in auth) return auth.response;
    const host = auth.participant;

    const target = await roomStore.getParticipantById(targetParticipantId);
    if (!target || target.roomId !== room.id || target.leftAt !== null) {
      return apiError("PARTICIPANT_NOT_FOUND", "Target participant is not active in this room", 404);
    }
    if (targetParticipantId === host.id) {
      return apiError("INVALID_TARGET", "You cannot moderate yourself", 400);
    }

    const roomPermissions = {
      allowScreenShare: room.settings.allowScreenShare,
      allowChat: room.settings.allowChat,
    };

    if (action === "kick") {
      await notifyLiveKitParticipantKicked(room.roomCode, targetParticipantId);
      // DB session revocation FIRST and unconditionally: previously a
      // LiveKit failure left the kicked participant's session fully valid.
      await roomStore.kickParticipant(targetParticipantId);
      let livekitRevoked = true;
      try {
        await revokeLiveKitParticipant(room.roomCode, targetParticipantId);
      } catch (err) {
        livekitRevoked = false;
        console.error("[API /moderate] LiveKit kick revoke failed:", err instanceof Error ? err.message : err);
      }
      return json({ success: true, message: "Participant removed", livekitRevoked });
    }

    if (action === "mute" || action === "toggle_screen_share") {
      // Schema requires the explicit boolean for both actions
      // (toggle_screen_share previously defaulted to GRANTING share).
      const nextMuted = action === "mute" ? muted! : target.isMutedByHost;
      const nextScreenShare = action === "toggle_screen_share" ? canScreenShare! : target.canScreenShare;
      let updated;
      try {
        updated = await roomStore.updateParticipantPermissions(targetParticipantId, {
          isMutedByHost: nextMuted,
          canScreenShare: nextScreenShare,
        });
      } catch (err) {
        if (err instanceof RoomEndedError) return apiError("ROOM_ENDED", "This room has ended.", 410);
        throw err;
      }
      let liveApplied = false;
      try {
        liveApplied = await setLiveKitParticipantHostPermissions(room.roomCode, targetParticipantId, {
          canScreenShare: nextScreenShare,
          isMutedByHost: nextMuted,
          isHost: target.role === "host",
          ...roomPermissions,
        });
      } catch (err) {
        // DB is authoritative; the participant's next token (via /session)
        // carries the new grants. Report instead of failing the action.
        console.error("[API /moderate] live permission push failed:", err instanceof Error ? err.message : err);
      }
      return json({
        success: true,
        participant: serializeParticipant(updated),
        muted: nextMuted,
        canScreenShare: nextScreenShare,
        liveApplied,
      });
    }

    if (action === "transfer_host") {
      try {
        await roomStore.transferHost(room.id, targetParticipantId);
      } catch (err) {
        if (err instanceof RoomEndedError) return apiError("ROOM_ENDED", "This room has ended.", 410);
        throw err;
      }

      // Refresh live permissions + isHost metadata for BOTH parties.
      // LiveKit ParticipantPermission has no roomAdmin field, so admin
      // rights change only with a fresh token: the caller (old host) gets
      // one in this response; the new host must refresh via /session
      // (the host_transferred broadcast tells their client to do so).
      for (const [participant, isHost] of [[host, false], [target, true]] as const) {
        try {
          await setLiveKitParticipantHostPermissions(room.roomCode, participant.id, {
            canScreenShare: participant.canScreenShare,
            isMutedByHost: participant.isMutedByHost,
            isHost,
            ...roomPermissions,
          });
        } catch (err) {
          console.error("[API /moderate] transfer live permission push failed:", err instanceof Error ? err.message : err);
        }
      }
      await notifyLiveKitHostTransferred(room.roomCode, targetParticipantId);

      const livekitToken = await createLiveKitToken({
        roomCode: room.roomCode,
        participantId: host.id,
        participantName: host.displayName,
        isHost: false,
        avatar: host.avatar,
        canScreenShare: host.canScreenShare,
        isMutedByHost: host.isMutedByHost,
        ...roomPermissions,
      });

      return json({
        success: true,
        message: "Host transferred successfully",
        hostParticipantId: targetParticipantId,
        // Fresh demoted token for the caller; new host refreshes via /session.
        livekitToken,
        livekitUrl: getClientLiveKitUrl(),
        newHostMustRefreshToken: true,
      });
    }

    return apiError("UNSUPPORTED_ACTION", "Unsupported moderation action", 400);
  } catch (error) {
    return internalError("/api/rooms/[code]/moderate", error, "Moderation action failed");
  }
}
