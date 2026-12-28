import { createHmac } from "node:crypto";
import { roomStore, type RateLimitResult } from "@/server/db";

export type { RateLimitResult };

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

/**
 * Join password-guessing caps (15-minute windows). Only FAILED password
 * attempts count toward the per-room cap, and open (passwordless) rooms are
 * not capped per-room at all: previously every join attempt counted, so an
 * attacker could burn 30 attempts and lock legitimate guests out of a room
 * for 15 minutes (and legitimate joins/retries burned the budget too).
 * - Per room+IP: consumed up-front (atomic), so one address gets at most
 *   ROOM_JOIN_IP_ATTEMPT_LIMIT password attempts per window and can only
 *   lock out itself.
 * - Per room (all IPs): peeked before bcrypt, incremented only on failure,
 *   bounding distributed guessing. The cap is higher than the old 30
 *   because successes no longer consume it; an attacker must still make
 *   this many wrong guesses before legitimate password joins are paused,
 *   and Retry-After then reflects the real remaining window.
 */
export const ROOM_JOIN_ATTEMPT_LIMIT = 60;
export const ROOM_JOIN_IP_ATTEMPT_LIMIT = 10;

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
): Promise<RateLimitResult> {
  const address = getClientIp(request);
  return roomStore.consumeRateLimit(bucketKey(`${endpoint}:${address}`), LIMITS[endpoint], WINDOW_MS);
}

function roomJoinFailureKey(roomCode: string): string {
  return bucketKey(`room-join-failures:${roomCode.toLowerCase()}`);
}

/**
 * Gate a password-join attempt BEFORE any bcrypt work. Call only when the
 * room actually has a password. Checks the per-room failure cap (peek, no
 * hit recorded for legitimate/successful joins) and consumes one slot of
 * the caller's per-room+IP attempt budget.
 */
export async function checkRoomJoinAttemptLimit(
  request: Request,
  roomCode: string,
): Promise<RateLimitResult> {
  const failures = await roomStore.peekRateLimit(
    roomJoinFailureKey(roomCode),
    ROOM_JOIN_ATTEMPT_LIMIT,
    WINDOW_MS,
  );
  if (!failures.allowed) return failures;
  const address = getClientIp(request);
  return roomStore.consumeRateLimit(
    bucketKey(`room-join-ip:${roomCode.toLowerCase()}:${address}`),
    ROOM_JOIN_IP_ATTEMPT_LIMIT,
    WINDOW_MS,
  );
}

/** Record a failed password attempt against the per-room failure cap. */
export async function recordRoomJoinFailure(roomCode: string): Promise<void> {
  await roomStore.consumeRateLimit(
    roomJoinFailureKey(roomCode),
    ROOM_JOIN_ATTEMPT_LIMIT,
    WINDOW_MS,
  );
}
