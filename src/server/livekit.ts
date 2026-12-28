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

/**
 * Per-request timeout (seconds) for every LiveKit server API call, so a
 * wedged LiveKit endpoint cannot hang an API route to the platform limit.
 * Normal calls complete in well under a second.
 */
export const LIVEKIT_REQUEST_TIMEOUT_SECONDS = 6;

export function getRoomServiceClient(): RoomServiceClient {
  const { apiKey, apiSecret, serverUrl } = getLiveKitConfig();
  return new RoomServiceClient(serverUrl, apiKey, apiSecret, {
    requestTimeout: LIVEKIT_REQUEST_TIMEOUT_SECONDS,
  });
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
 * Disconnect a participant and revoke tokens issued up to now, so an
 * unexpired JWT cannot be used to reconnect directly to LiveKit (bypassing
 * capacity/lock/password checks in the join API). Used for kick, leave, and
 * host transfer (the old host's roomAdmin token must not survive demotion;
 * they reconnect with the fresh member token from the transfer response).
 *
 * revokeTokenTs is now+1s: LiveKit invalidates tokens whose nbf is BEFORE
 * the timestamp, so +1 also covers a token minted in the same second as
 * the kick/transfer (e.g. a racing /session refresh). Callers issuing a
 * replacement token must wait until that second (see
 * waitForTokenRevocationSecond) or the fresh token would be born revoked.
 *
 * Returns the revocation timestamp (seconds), or null when the participant
 * was not present in LiveKit. Residual risk, documented not hidden: if the
 * participant never connected (or the room does not exist in LiveKit yet),
 * LiveKit has nowhere to record the revocation and a previously issued JWT
 * can still join directly until it expires (2h TTL).
 */
export async function revokeLiveKitParticipant(
  roomCode: string,
  participantId: string,
): Promise<number | null> {
  const client = getRoomServiceClient();
  const revokeTokenTs = Math.floor(Date.now() / 1000) + 1;
  try {
    await client.removeParticipant(roomCode, participantId, {
      revokeTokenTs: BigInt(revokeTokenTs),
    });
    return revokeTokenTs;
  } catch (err) {
    if (isNotFoundError(err)) return null;
    throw err;
  }
}

/** Wait until a token minted now would have nbf >= revokeTokenTs. */
export async function waitForTokenRevocationSecond(
  revokeTokenTs: number | null,
): Promise<void> {
  if (!revokeTokenTs) return;
  const waitMs = revokeTokenTs * 1000 - Date.now();
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
}

export async function kickLiveKitParticipant(roomCode: string, participantId: string): Promise<number | null> {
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
  /** No roomName lists every ingress in the project (for stale pruning). */
  listIngress(opts?: { roomName?: string }): Promise<IngressInfo[]>;
  createIngress(inputType: IngressInput, opts: CreateIngressOptions): Promise<IngressInfo>;
  deleteIngress(ingressId: string): Promise<IngressInfo>;
}

export function getIngressClient(): IngressClient {
  const { apiKey, apiSecret, serverUrl } = getLiveKitConfig();
  return new IngressClient(serverUrl, apiKey, apiSecret, {
    requestTimeout: LIVEKIT_REQUEST_TIMEOUT_SECONDS,
  });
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

// IngressState.Status: 0 inactive, 1 buffering, 2 publishing, 3 error, 4 complete.
const INGRESS_BUFFERING = 1;
const INGRESS_PUBLISHING = 2;
/**
 * Other rooms' ingresses are pruned only when their last activity is older
 * than this (see pruneStaleMovieIngresses griefing guard).
 */
const STALE_INGRESS_AGE_MS = 10 * 60 * 1000;

function isMovieIngress(ingress: IngressInfo): boolean {
  return (
    ingress.participantIdentity === MOVIE_PARTICIPANT_IDENTITY ||
    ingress.name?.startsWith("addaroom-movie-")
  );
}

function isActivelyStreaming(ingress: IngressInfo): boolean {
  const status = ingress.state?.status;
  return status === INGRESS_BUFFERING || status === INGRESS_PUBLISHING;
}

/** Last-activity time in ms from ingress state timestamps, or null. */
function ingressLastActivityMs(ingress: IngressInfo): number | null {
  const state = ingress.state;
  if (!state) return null;
  const raw = state.updatedAt || state.endedAt || state.startedAt;
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  // LiveKit timestamps are seconds; tolerate milliseconds too.
  return value > 1e12 ? value : value * 1000;
}

/**
 * Delete orphaned movie ingresses so the project's total-ingress limit
 * doesn't block new movies. Orphans accumulate when rooms end or dialogs
 * close without cleanup. Rules:
 * - This room's own movie ingresses always go (replacement revokes the old
 *   key). Non-movie ingresses are never touched, even in this room.
 * - Other rooms (griefing guard — anyone can become a host and trigger a
 *   prune by creating a movie stream): an ingress is deleted ONLY when it
 *   is provably stale — not actively streaming, with a known last-activity
 *   timestamp older than STALE_INGRESS_AGE_MS. Young waiting ingresses
 *   (host about to start ffmpeg), recently-errored/completed ones, and
 *   ingresses with unknown age are all left alone, even under project
 *   limit pressure; the create then surfaces INGRESS_LIMIT instead of
 *   sacrificing another room's stream.
 * Best-effort: a failed delete is logged and skipped, never thrown.
 * Returns how many were deleted. Never logs stream keys.
 */
export async function pruneStaleMovieIngresses(
  roomCode: string,
  client: MovieIngressClient,
  options: { now?: number } = {},
): Promise<number> {
  const now = options.now ?? Date.now();
  const all = await client.listIngress();
  const toDelete = new Map<string, IngressInfo>();
  for (const ingress of all) {
    if (!ingress.ingressId || !isMovieIngress(ingress)) continue;
    if (ingress.roomName === roomCode) {
      toDelete.set(ingress.ingressId, ingress);
      continue;
    }
    if (isActivelyStreaming(ingress)) continue;
    const last = ingressLastActivityMs(ingress);
    if (last !== null && now - last > STALE_INGRESS_AGE_MS) {
      toDelete.set(ingress.ingressId, ingress);
    }
  }

  let deleted = 0;
  for (const ingress of toDelete.values()) {
    try {
      await client.deleteIngress(ingress.ingressId);
      deleted += 1;
    } catch (err) {
      console.warn(
        "[movie-stream] stale ingress delete failed:",
        err instanceof Error ? err.message : "unknown error",
      );
    }
  }
  if (deleted > 0) {
    console.info(`[movie-stream] pruned ${deleted} stale ingress(es) before create`);
  }
  return deleted;
}

function isIngressLimitError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /ingress.*limit|limit exceeded/i.test(message);
}

/**
 * Create the room's movie ingress, deleting any existing ingress for the
 * room first (one movie at a time; also revokes any previously issued key)
 * and pruning provably-stale orphaned ingresses from other rooms. On a
 * limit-exceeded error, prunes stale orphans once more and retries once —
 * it never deletes another room's young/active ingress to make room.
 */
export async function createMovieIngress(
  roomCode: string,
  client: MovieIngressClient = getIngressClient(),
): Promise<MovieIngressCreated> {
  await pruneStaleMovieIngresses(roomCode, client);

  const attempt = async (): Promise<IngressInfo> => {
    try {
      return await client.createIngress(IngressInput.RTMP_INPUT, buildMovieIngressOptions(roomCode));
    } catch (err) {
      // Some LiveKit deployments reject custom encoding options; the preset
      // (1080p30 high-motion, 3 layers, stereo) is the supported fallback.
      // Only retry on argument-style rejections, not auth/enablement errors.
      const message = err instanceof Error ? err.message : String(err);
      if (!/invalid|argument|unsupported|encoding/i.test(message)) throw err;
      return client.createIngress(
        IngressInput.RTMP_INPUT,
        buildMovieIngressPresetOptions(roomCode),
      );
    }
  };

  let info: IngressInfo;
  try {
    info = await attempt();
  } catch (err) {
    if (!isIngressLimitError(err)) throw err;
    console.warn("[movie-stream] ingress limit hit; pruning stale orphans and retrying");
    await pruneStaleMovieIngresses(roomCode, client);
    info = await attempt();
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
      // Do not echo LiveKit's raw ingress error to the client.
      return { status: "error", error: "The movie stream reported an error. Stop it and create a new stream." };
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
  if (/ingress.*limit|limit exceeded/i.test(raw)) {
    return {
      code: "INGRESS_LIMIT",
      message:
        "Too many leftover movie streams were using up the streaming slots — they have been cleaned up. Please try creating the stream again.",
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
