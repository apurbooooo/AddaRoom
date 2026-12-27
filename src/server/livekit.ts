import { AccessToken, RoomServiceClient, TrackSource, DataPacket_Kind } from "livekit-server-sdk";
import { getServerLiveKitUrl } from "@/lib/livekit-url";
import { DEFAULT_AVATAR_ID } from "@/lib/avatar-catalog";

function getLiveKitConfig() {
  const production = process.env.NODE_ENV === "production";
  const apiKey = process.env.LIVEKIT_API_KEY || (production ? "" : "devkey");
  const apiSecret = process.env.LIVEKIT_API_SECRET || (production ? "" : "secret");
  const rawUrl = process.env.LIVEKIT_URL || process.env.NEXT_PUBLIC_LIVEKIT_URL || (production ? "" : "http://localhost:7880");

  if (!apiKey || !apiSecret || !rawUrl ||
      (production && (apiKey === "devkey" || apiSecret === "secret"))) {
    throw new Error("LIVEKIT_API_KEY, LIVEKIT_API_SECRET, and LIVEKIT_URL (or NEXT_PUBLIC_LIVEKIT_URL) must be configured in production");
  }

  const serverUrl = getServerLiveKitUrl();
  return { apiKey, apiSecret, serverUrl };
}

export function assertLiveKitConfigured(): void {
  getLiveKitConfig();
}

export interface ParticipantPermissions {
  canScreenShare: boolean;
  isMutedByHost: boolean;
  /** Room-level settings (RoomSettings); enforced in token/live grants. */
  allowScreenShare?: boolean;
  allowChat?: boolean;
}

export async function createLiveKitToken(params: {
  roomCode: string;
  participantId: string;
  participantName: string;
  isHost: boolean;
  avatar?: string;
  canScreenShare?: boolean;
  isMutedByHost?: boolean;
  allowScreenShare?: boolean;
  allowChat?: boolean;
}): Promise<string> {
  const { apiKey, apiSecret } = getLiveKitConfig();
  const at = new AccessToken(apiKey, apiSecret, {
    identity: params.participantId,
    name: params.participantName,
    metadata: JSON.stringify({
      avatar: params.avatar || DEFAULT_AVATAR_ID,
      isHost: params.isHost,
    }),
    ttl: "2h", // 2-hour TTL prevents expiry mid-session while still limiting stale-token exposure
  });

  at.addGrant({
    roomJoin: true,
    room: params.roomCode,
    // Per the LiveKit SDK, canPublishSources supersedes canPublish: only the
    // listed sources may publish. A host-muted participant therefore keeps
    // camera/screen-share and loses only the microphone — the same result
    // as the live-permission path (previously a fresh token for a muted
    // participant could not publish anything at all).
    canPublish: true,
    canPublishSources: getParticipantTrackSources({
      canScreenShare: params.canScreenShare ?? true,
      isMutedByHost: params.isMutedByHost ?? false,
      allowScreenShare: params.allowScreenShare,
    }),
    canPublishData: params.allowChat ?? true,
    canSubscribe: true,
    roomAdmin: params.isHost,
  });

  return await at.toJwt();
}

export function getParticipantTrackSources(options: {
  canScreenShare: boolean;
  isMutedByHost: boolean;
  allowScreenShare?: boolean;
}): TrackSource[] {
  const sources = [TrackSource.CAMERA];
  if (!options.isMutedByHost) sources.push(TrackSource.MICROPHONE);
  if (options.canScreenShare && options.allowScreenShare !== false) {
    sources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
  }
  return sources;
}

export function getRoomServiceClient(): RoomServiceClient {
  const { apiKey, apiSecret, serverUrl } = getLiveKitConfig();
  return new RoomServiceClient(serverUrl, apiKey, apiSecret);
}

function isNotFoundError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: unknown })?.code;
  return /not[ _-]?found/i.test(message) || code === "not_found" || code === 5;
}

/**
 * Delete the LiveKit room. Throws on failure (the end-room route surfaces
 * this instead of silently leaving a joinable LiveKit room behind); a room
 * that does not exist in LiveKit is already in the desired state.
 */
export async function closeLiveKitRoom(roomCode: string): Promise<void> {
  const client = getRoomServiceClient();
  try {
    await client.deleteRoom(roomCode);
  } catch (err) {
    if (isNotFoundError(err)) return;
    throw err;
  }
}

/**
 * Disconnect a participant and revoke tokens issued before now, so an
 * unexpired JWT cannot be used to reconnect directly to LiveKit (bypassing
 * capacity/lock/password checks in the join API). Used for kick AND leave.
 * If the participant/room is not present in LiveKit there is nothing live
 * to disconnect; note LiveKit offers no way to revoke a token for a
 * participant who never connected, so that residual window (until JWT
 * expiry) is documented rather than hidden.
 */
export async function revokeLiveKitParticipant(roomCode: string, participantId: string): Promise<void> {
  const client = getRoomServiceClient();
  try {
    await client.removeParticipant(roomCode, participantId, {
      revokeTokenTs: BigInt(Math.floor(Date.now() / 1000)),
    });
  } catch (err) {
    if (isNotFoundError(err)) return;
    throw err;
  }
}

export async function kickLiveKitParticipant(roomCode: string, participantId: string): Promise<void> {
  return revokeLiveKitParticipant(roomCode, participantId);
}

async function sendServerHostCommand(roomCode: string, packet: Record<string, unknown>, destinationIdentities?: string[]): Promise<void> {
  const client = getRoomServiceClient();
  const data = new TextEncoder().encode(JSON.stringify(packet));
  try {
    await client.sendData(roomCode, data, DataPacket_Kind.RELIABLE, {
      ...(destinationIdentities ? { destinationIdentities } : {}),
      topic: "server-room-control",
    });
  } catch {
    // Best-effort in-room feedback; DB/session state is authoritative.
  }
}

export async function notifyLiveKitParticipantKicked(roomCode: string, participantId: string): Promise<void> {
  await sendServerHostCommand(roomCode, {
    type: "host_command",
    action: "kick",
    targetParticipantId: participantId,
  }, [participantId]);
}

/** Tell the room who the host now is (transfer or leave-promotion). */
export async function notifyLiveKitHostTransferred(roomCode: string, newHostParticipantId: string): Promise<void> {
  await sendServerHostCommand(roomCode, {
    type: "host_command",
    action: "host_transferred",
    targetParticipantId: newHostParticipantId,
    payload: { hostParticipantId: newHostParticipantId },
  });
}

export async function muteLiveKitParticipant(roomCode: string, participantId: string, trackSid: string): Promise<void> {
  const client = getRoomServiceClient();
  await client.mutePublishedTrack(roomCode, participantId, trackSid, true);
}

/**
 * Push live permissions (+ host flag in metadata) to a connected
 * participant. Returns false when the participant is not currently in the
 * LiveKit room — their next token (via /session) will carry the new grants.
 * Note: LiveKit's ParticipantPermission has no roomAdmin field, so host
 * admin rights only change with a fresh token; callers must arrange a
 * token refresh (see moderate transfer_host response / /session).
 */
export async function setLiveKitParticipantHostPermissions(
  roomCode: string,
  participantId: string,
  permissions: ParticipantPermissions & { isHost?: boolean },
): Promise<boolean> {
  const client = getRoomServiceClient();
  let active;
  try {
    active = await client.listParticipants(roomCode);
  } catch (err) {
    if (isNotFoundError(err)) return false;
    throw err;
  }
  const participant = active.find((item) => item.identity === participantId);
  if (!participant) return false;

  let metadata: Record<string, unknown> = {};
  try {
    metadata = JSON.parse(participant.metadata || "{}") as Record<string, unknown>;
  } catch {
    metadata = {};
  }
  if (typeof permissions.isHost === "boolean") metadata.isHost = permissions.isHost;

  await client.updateParticipant(roomCode, participantId, {
    metadata: JSON.stringify(metadata),
    permission: {
      canSubscribe: true,
      canPublish: true,
      canPublishData: permissions.allowChat ?? true,
      canPublishSources: getParticipantTrackSources(permissions),
    },
  });

  const screenShareAllowed = permissions.canScreenShare && permissions.allowScreenShare !== false;
  for (const track of participant.tracks ?? []) {
    const isMicrophone = track.source === TrackSource.MICROPHONE;
    const isScreenShareTrack = track.source === TrackSource.SCREEN_SHARE || track.source === TrackSource.SCREEN_SHARE_AUDIO;
    if (isMicrophone) {
      await client.mutePublishedTrack(roomCode, participantId, track.sid, permissions.isMutedByHost);
    }
    if (isScreenShareTrack) {
      await client.mutePublishedTrack(roomCode, participantId, track.sid, !screenShareAllowed);
    }
  }
  return true;
}
