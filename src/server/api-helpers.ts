import { NextResponse } from "next/server";
import type { ParticipantModel, RoomModel } from "@/types";
import { roomStore, RoomEndedError, UnauthorizedHostError } from "@/server/db";
import { normalizeRoomCode } from "@/lib/crypto";
import { checkEndpointRateLimit, type RateLimitEndpoint } from "@/server/rate-limit";
import { isDatabaseTimeoutError } from "@/server/db/postgres-options";

/**
 * Shared API-route helpers: consistent error shape, no-store caching,
 * bounded JSON body parsing, room-code validation, safe serialization.
 *
 * Error shape everywhere: { error: "MACHINE_CODE", code: "MACHINE_CODE",
 * message: "Human readable" } — `code` duplicates `error` because existing
 * clients read either field. Raw internal error messages are never returned.
 */

export const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export function json(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...NO_STORE_HEADERS, ...extraHeaders } });
}

export function apiError(code: string, message: string, status: number, extra: Record<string, unknown> = {}): NextResponse {
  return json({ error: code, code, message, ...extra }, status);
}

/** Generic 500 — logs the real error server-side, returns nothing internal. */
export function internalError(context: string, error: unknown, message = "Something went wrong. Please try again."): NextResponse {
  console.error(`[API ${context}]`, error instanceof Error ? error.stack || error.message : error);
  // A DB stall must surface as a fast, retryable 503 — never hang to the
  // platform function timeout (2026-12-27: 154 x 300s timeouts).
  if (isDatabaseTimeoutError(error)) {
    return json(
      {
        error: "DATABASE_TIMEOUT",
        code: "DATABASE_TIMEOUT",
        message: "The service is temporarily slow. Please try again in a moment.",
      },
      503,
      { "Retry-After": "5" },
    );
  }
  return apiError("INTERNAL_ERROR", message, 500);
}

export function validationError(message: string, details?: unknown): NextResponse {
  return apiError("VALIDATION_ERROR", message, 400, details === undefined ? {} : { details });
}

export function roomNotFound(): NextResponse {
  return apiError("ROOM_NOT_FOUND", "Room not found", 404);
}

/** Returns the normalized code, or null when the format is invalid. */
export function parseRoomCodeParam(code: string): string | null {
  try {
    return normalizeRoomCode(decodeURIComponent(code));
  } catch {
    return null;
  }
}

const MAX_BODY_BYTES = 16 * 1024;

export type ParsedBody = { ok: true; body: unknown } | { ok: false; response: NextResponse };

/** Read a JSON body with a hard size cap (checked before and after read). */
export async function parseJsonBody(req: Request, maxBytes = MAX_BODY_BYTES): Promise<ParsedBody> {
  const declared = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, response: apiError("PAYLOAD_TOO_LARGE", "Request body too large", 413) };
  }
  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, response: apiError("INVALID_JSON", "Invalid JSON body", 400) };
  }
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    return { ok: false, response: apiError("PAYLOAD_TOO_LARGE", "Request body too large", 413) };
  }
  if (!text.trim()) return { ok: true, body: {} };
  try {
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: apiError("INVALID_JSON", "Invalid JSON body", 400) };
  }
}

/** Returns a 429 response when limited, otherwise null. */
export async function rateLimitGuard(
  req: Request,
  endpoint: RateLimitEndpoint,
  message = "Too many requests. Try again later.",
): Promise<NextResponse | null> {
  const result = await checkEndpointRateLimit(req, endpoint);
  if (result.allowed) return null;
  return rateLimitedResponse(message, result.retryAfterSeconds);
}

/** 429 with an accurate Retry-After (seconds until the window resets). */
export function rateLimitedResponse(message: string, retryAfterSeconds: number): NextResponse {
  return json(
    { error: "RATE_LIMITED", code: "RATE_LIMITED", message },
    429,
    { "Retry-After": String(Math.max(1, Math.ceil(retryAfterSeconds || 1))) },
  );
}

/**
 * Map store errors from host mutations: a host re-check that fails inside
 * the transaction (host transferred/kicked after route auth) is a 403, an
 * ended/expired room is a 410. Returns null for anything else (rethrow).
 */
export function hostMutationError(err: unknown): NextResponse | null {
  if (err instanceof UnauthorizedHostError) {
    return apiError("FORBIDDEN", err.message, 403);
  }
  if (err instanceof RoomEndedError) {
    return apiError("ROOM_ENDED", "This room has ended.", 410);
  }
  return null;
}

/**
 * The ONLY participant shape that may leave the server. In particular it
 * never includes sessionSecretHash (or any credential material).
 */
export function serializeParticipant(p: ParticipantModel) {
  return {
    id: p.id,
    displayName: p.displayName,
    avatar: p.avatar,
    role: p.role,
    joinedAt: p.joinedAt.toISOString(),
    canScreenShare: p.canScreenShare,
    isMutedByHost: p.isMutedByHost,
  };
}


/** Resolve a [code] param to a room, or the error response to return. */
export async function resolveRoom(
  code: string,
): Promise<{ room: RoomModel } | { response: NextResponse }> {
  const normalized = parseRoomCodeParam(code);
  if (!normalized) return { response: roomNotFound() };
  const room = await roomStore.getRoomByCode(normalized);
  if (!room) return { response: roomNotFound() };
  return { room };
}

/** Verify a participant session (optionally host-only). */
export async function authenticateParticipant(
  room: RoomModel,
  participantId: string,
  sessionSecret: string,
  options: { hostOnly?: boolean; hostMessage?: string } = {},
): Promise<{ participant: ParticipantModel } | { response: NextResponse }> {
  const participant = await roomStore.verifyParticipantSession(room.id, participantId, sessionSecret);
  if (!participant) {
    return { response: apiError("UNAUTHORIZED", "Invalid or expired session", 401) };
  }
  if (options.hostOnly && participant.role !== "host") {
    return {
      response: apiError(
        "FORBIDDEN",
        options.hostMessage || "Only the room host can perform this action",
        403,
      ),
    };
  }
  return { participant };
}
