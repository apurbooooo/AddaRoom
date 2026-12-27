import { ClientSession } from "@/types";

const SESSION_PREFIX = "addaroom_session_";

/** Stored sessions are dropped after this long even if the room lives on. */
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

const MAX_FIELD_LENGTH = 512;

function isBoundedString(value: unknown, max = MAX_FIELD_LENGTH): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

/**
 * Validates an untrusted value as a ClientSession. Returns a clean copy with
 * only known fields, or null when the shape is wrong or the session expired.
 * Legacy sessions without `expiresAt` are accepted once; the next save stamps
 * an expiry. When `roomCode` is given it must match (case-insensitively).
 */
export function validateClientSession(
  value: unknown,
  roomCode?: string,
  now: number = Date.now(),
): ClientSession | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (!isBoundedString(raw.roomId)) return null;
  if (!isBoundedString(raw.roomCode, 64)) return null;
  if (!isBoundedString(raw.participantId)) return null;
  if (!isBoundedString(raw.sessionSecret)) return null;
  if (!isBoundedString(raw.displayName, 128)) return null;
  if (!isBoundedString(raw.avatar, 128)) return null;
  if (raw.role !== "host" && raw.role !== "member") return null;
  if (roomCode && raw.roomCode.toLowerCase() !== roomCode.toLowerCase()) return null;

  let expiresAt: number | undefined;
  if (raw.expiresAt !== undefined) {
    if (typeof raw.expiresAt !== "number" || !Number.isFinite(raw.expiresAt)) return null;
    if (raw.expiresAt <= now) return null;
    expiresAt = raw.expiresAt;
  }

  return {
    roomId: raw.roomId,
    roomCode: raw.roomCode,
    participantId: raw.participantId,
    sessionSecret: raw.sessionSecret,
    displayName: raw.displayName,
    avatar: raw.avatar,
    role: raw.role,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
}

export function saveRoomSession(session: ClientSession): void {
  if (typeof window === "undefined") return;
  const validated = validateClientSession(session);
  if (!validated) return;
  const toStore: ClientSession = {
    ...validated,
    expiresAt: validated.expiresAt ?? Date.now() + SESSION_TTL_MS,
  };
  try {
    localStorage.setItem(
      `${SESSION_PREFIX}${toStore.roomCode.toLowerCase()}`,
      JSON.stringify(toStore),
    );
  } catch (err) {
    console.warn("Failed to persist session to localStorage", err);
  }
}

export function getRoomSession(roomCode: string): ClientSession | null {
  if (typeof window === "undefined") return null;
  const key = `${SESSION_PREFIX}${roomCode.toLowerCase()}`;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      localStorage.removeItem(key);
      return null;
    }
    const session = validateClientSession(parsed, roomCode);
    if (!session) {
      // Corrupt, mismatched, or expired — drop it so we never loop on it.
      localStorage.removeItem(key);
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

export function clearRoomSession(roomCode: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(`${SESSION_PREFIX}${roomCode.toLowerCase()}`);
  } catch {}
}
