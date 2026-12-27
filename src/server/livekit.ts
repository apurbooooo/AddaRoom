import {
  AccessToken,
  RoomServiceClient,
  TrackSource,
  DataPacket_Kind,
  IngressClient,
  IngressInput,
  IngressAudioEncodingOptions,
  IngressAudioEncodingPreset,
  IngressAudioOptions,
  IngressVideoEncodingOptions,
  IngressVideoEncodingPreset,
  IngressVideoOptions,
  AudioCodec,
  VideoCodec,
  type CreateIngressOptions,
  type IngressInfo,
} from "livekit-server-sdk";
import { getServerLiveKitUrl } from "@/lib/livekit-url";
import { DEFAULT_AVATAR_ID } from "@/lib/avatar-catalog";
import {
  MOVIE_PARTICIPANT_IDENTITY,
  MOVIE_PARTICIPANT_NAME,
  type MovieStreamStatus,
} from "@/lib/movie-stream";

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

// ---------------------------------------------------------------------------
// Movie stream (LiveKit Ingress, RTMP)
//
// The host runs ffmpeg locally; it decodes their MKV/HEVC file and pushes
// RTMP to an ingress. The ingress joins as a pseudo-participant publishing
// screen-share-source tracks, so clients render it on the existing stage.
// The stream key is a secret: it is returned only to the authenticated host
// and must never be logged.
// ---------------------------------------------------------------------------

/** Minimal ingress-client surface, so tests can inject a fake. */
export interface MovieIngressClient {
  listIngress(opts: { roomName: string }): Promise<IngressInfo[]>;
  createIngress(inputType: IngressInput, opts: CreateIngressOptions): Promise<IngressInfo>;
  deleteIngress(ingressId: string): Promise<IngressInfo>;
}

export function getIngressClient(): IngressClient {
  const { apiKey, apiSecret, serverUrl } = getLiveKitConfig();
  return new IngressClient(serverUrl, apiKey, apiSecret);
}

type VideoQualityValue = IngressVideoEncodingOptions["layers"][number]["quality"];

/**
 * Transcoding options for the movie ingress: 1080p30 main layer at 7 Mbps
 * with 720p/360p simulcast layers for mobile viewers, stereo Opus audio
 * with DTX off (movie audio is not speech). Tracks use the screen-share
 * sources so every client shows the movie on the stage with its audio.
 */
export function buildMovieIngressOptions(roomCode: string): CreateIngressOptions {
  return {
    name: `addaroom-movie-${roomCode}`,
    roomName: roomCode,
    participantIdentity: MOVIE_PARTICIPANT_IDENTITY,
    participantName: MOVIE_PARTICIPANT_NAME,
    participantMetadata: JSON.stringify({ isMovieStream: true }),
    enableTranscoding: true,
    video: new IngressVideoOptions({
      name: "Movie",
      source: TrackSource.SCREEN_SHARE,
      encodingOptions: {
        case: "options",
        value: new IngressVideoEncodingOptions({
          videoCodec: VideoCodec.H264_HIGH,
          frameRate: 30,
          layers: [
            { quality: 2 as VideoQualityValue, width: 1920, height: 1080, bitrate: 7_000_000 },
            { quality: 1 as VideoQualityValue, width: 1280, height: 720, bitrate: 2_500_000 },
            { quality: 0 as VideoQualityValue, width: 640, height: 360, bitrate: 600_000 },
          ],
        }),
      },
    }),
    audio: new IngressAudioOptions({
      name: "Movie audio",
      source: TrackSource.SCREEN_SHARE_AUDIO,
      encodingOptions: {
        case: "options",
        value: new IngressAudioEncodingOptions({
          audioCodec: AudioCodec.OPUS,
          bitrate: 160_000,
          channels: 2,
          disableDtx: true,
        }),
      },
    }),
  };
}

/** Preset fallback if the LiveKit project rejects custom encoding options. */
export function buildMovieIngressPresetOptions(roomCode: string): CreateIngressOptions {
  return {
    name: `addaroom-movie-${roomCode}`,
    roomName: roomCode,
    participantIdentity: MOVIE_PARTICIPANT_IDENTITY,
    participantName: MOVIE_PARTICIPANT_NAME,
    participantMetadata: JSON.stringify({ isMovieStream: true }),
    enableTranscoding: true,
    video: new IngressVideoOptions({
      name: "Movie",
      source: TrackSource.SCREEN_SHARE,
      encodingOptions: {
        case: "preset",
        value: IngressVideoEncodingPreset.H264_1080P_30FPS_3_LAYERS_HIGH_MOTION,
      },
    }),
    audio: new IngressAudioOptions({
      name: "Movie audio",
      source: TrackSource.SCREEN_SHARE_AUDIO,
      encodingOptions: {
        case: "preset",
        value: IngressAudioEncodingPreset.OPUS_STEREO_96KBPS,
      },
    }),
  };
}

export interface MovieIngressCreated {
  ingressId: string;
  rtmpUrl: string;
  /** Secret — host only, never log. */
  streamKey: string;
}

/**
 * Create the room's movie ingress, deleting any existing ingress for the
 * room first (one movie at a time; also revokes any previously issued key).
 */
export async function createMovieIngress(
  roomCode: string,
  client: MovieIngressClient = getIngressClient(),
): Promise<MovieIngressCreated> {
  const existing = await client.listIngress({ roomName: roomCode });
  for (const ingress of existing) {
    if (ingress.ingressId) await client.deleteIngress(ingress.ingressId);
  }
  let info: IngressInfo;
  try {
    info = await client.createIngress(IngressInput.RTMP_INPUT, buildMovieIngressOptions(roomCode));
  } catch (err) {
    // Some LiveKit deployments reject custom encoding options; the preset
    // (1080p30 high-motion, 3 layers, stereo) is the supported fallback.
    // Only retry on argument-style rejections, not auth/enablement errors.
    const message = err instanceof Error ? err.message : String(err);
    if (!/invalid|argument|unsupported|encoding/i.test(message)) throw err;
    info = await client.createIngress(
      IngressInput.RTMP_INPUT,
      buildMovieIngressPresetOptions(roomCode),
    );
  }
  return { ingressId: info.ingressId, rtmpUrl: info.url, streamKey: info.streamKey };
}

/** Delete the room's movie ingress(es). Returns how many were removed. */
export async function deleteMovieIngress(
  roomCode: string,
  client: MovieIngressClient = getIngressClient(),
): Promise<number> {
  const existing = await client.listIngress({ roomName: roomCode });
  let deleted = 0;
  for (const ingress of existing) {
    if (ingress.participantIdentity !== MOVIE_PARTICIPANT_IDENTITY) continue;
    if (!ingress.ingressId) continue;
    await client.deleteIngress(ingress.ingressId);
    deleted += 1;
  }
  return deleted;
}

/** Best-effort cleanup for room end; never throws, never logs secrets. */
export async function deleteMovieIngressBestEffort(roomCode: string): Promise<void> {
  try {
    await deleteMovieIngress(roomCode);
  } catch (err) {
    console.warn(
      "[movie-stream] ingress cleanup failed:",
      err instanceof Error ? err.message : "unknown error",
    );
  }
}

/** Map the ingress state to a UI status. Never includes the stream key. */
export async function getMovieIngressStatus(
  roomCode: string,
  client: MovieIngressClient = getIngressClient(),
): Promise<{ status: MovieStreamStatus; error?: string }> {
  const existing = await client.listIngress({ roomName: roomCode });
  const movie = existing.find(
    (ingress) => ingress.participantIdentity === MOVIE_PARTICIPANT_IDENTITY,
  );
  if (!movie) return { status: "none" };
  // IngressState_Status: 0 inactive, 1 buffering, 2 publishing, 3 error, 4 complete.
  switch (movie.state?.status) {
    case 2:
      return { status: "streaming" };
    case 3:
      return { status: "error", error: movie.state?.error || undefined };
    case 4:
      return { status: "complete" };
    default:
      return { status: "waiting" };
  }
}

/** Human-readable explanation for ingress API failures. */
export function describeIngressError(err: unknown): { code: string; message: string; status: number } {
  const raw = err instanceof Error ? err.message : String(err);
  if (/not enabled|disabled|ingress.*(not|un)available/i.test(raw)) {
    return {
      code: "INGRESS_NOT_ENABLED",
      message:
        "Movie streaming isn't enabled on this LiveKit project yet. Enable Ingress in the LiveKit Cloud project settings, then try again. Screen sharing a VLC window still works meanwhile.",
      status: 503,
    };
  }
  if (/permission|unauthorized|forbidden|401|403/i.test(raw)) {
    return {
      code: "INGRESS_FORBIDDEN",
      message:
        "LiveKit refused the movie stream request (permission denied). Check that Ingress is enabled for the project's API key.",
      status: 502,
    };
  }
  return {
    code: "INGRESS_FAILED",
    message: "Could not set up the movie stream. Please try again in a moment.",
    status: 502,
  };
}
