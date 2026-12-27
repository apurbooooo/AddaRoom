import { createHmac } from "node:crypto";
import { roomStore } from "@/server/db";

const WINDOW_MS = 15 * 60 * 1000;

export type RateLimitEndpoint =
  | "create-room"
  | "join-room"
  | "media-queue-write"
  | "media-queue-read"
  | "room-read"
  | "session"
  | "movie-stream"
  | "room-mutate";

const LIMITS: Record<RateLimitEndpoint, number> = {
  "create-room": 20,
  "join-room": 20,
  "media-queue-write": 60,
  // Queue polling runs every ~4s per participant (~225/15min); leave headroom.
  "media-queue-read": 900,
  "room-read": 120,
  "session": 60,
  // Authenticated mutations (leave/lock/title/password/moderate/end/delete).
  "room-mutate": 120,
  // Host-only movie ingress create/stop plus status polling every ~5s
  // while the dialog is open (~180/15min); leave headroom.
  "movie-stream": 300,
};

/** Per-room join/password attempt cap (distributed guessing defence). */
export const ROOM_JOIN_ATTEMPT_LIMIT = 30;

function rateLimitSecret(): string {
  const secret = process.env.RATE_LIMIT_SECRET
    || process.env.LIVEKIT_API_SECRET
    || (process.env.NODE_ENV === "production" ? "" : "local-development-rate-limit-key");
  if (!secret || (process.env.NODE_ENV === "production" && secret === "local-development-rate-limit-key")) {
    throw new Error("RATE_LIMIT_SECRET or LIVEKIT_API_SECRET must be configured in production");
  }
  return secret;
}

/**
 * Client IP for rate limiting, deployment-aware:
 * - On Vercel (VERCEL env present) the platform sets/overwrites the
 *   forwarded headers, so they can be trusted.
 * - Self-hosted behind a trusted proxy: set TRUST_PROXY=true and only
 *   X-Real-IP is trusted (the proxy must overwrite it; Caddy does).
 * - Otherwise forwarded headers are attacker-controlled and ignored;
 *   all clients share the "unknown-client" bucket (fail-closed, if blunt).
 */
export function getClientIp(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): string {
  if (env.VERCEL) {
    return request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim()
      || request.headers.get("x-real-ip")?.trim()
      || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
      || "unknown-client";
  }
  if (env.TRUST_PROXY === "true") {
    return request.headers.get("x-real-ip")?.trim() || "unknown-client";
  }
  return "unknown-client";
}

function bucketKey(scope: string): string {
  return createHmac("sha256", rateLimitSecret()).update(scope).digest("hex");
}

export async function checkEndpointRateLimit(
  request: Request,
  endpoint: RateLimitEndpoint,
): Promise<boolean> {
  const address = getClientIp(request);
  return roomStore.consumeRateLimit(bucketKey(`${endpoint}:${address}`), LIMITS[endpoint], WINDOW_MS);
}

/**
 * Per-room cap on join attempts (all IPs combined). Call after the room is
 * known to exist and before any bcrypt password verification, so password
 * guessing is slowed even from many addresses.
 */
export async function checkRoomJoinAttemptLimit(roomCode: string): Promise<boolean> {
  return roomStore.consumeRateLimit(
    bucketKey(`room-join:${roomCode.toLowerCase()}`),
    ROOM_JOIN_ATTEMPT_LIMIT,
    WINDOW_MS,
  );
}
