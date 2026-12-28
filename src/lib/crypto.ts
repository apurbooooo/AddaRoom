import crypto from "crypto";

export function generateRoomCode(): string {
  // Format: 3 letters - 3 digits, e.g. "kap-729" (see lib/room-code.ts).
  // No ambiguous i/l/o or 0/1. Crypto-random with rejection sampling so
  // every character is uniformly distributed.
  const getRand = (charset: string, len: number) => {
    let res = "";
    const limit = 256 - (256 % charset.length);
    while (res.length < len) {
      const bytes = crypto.randomBytes(len - res.length);
      for (const byte of bytes) {
        if (byte < limit) res += charset[byte % charset.length];
        if (res.length === len) break;
      }
    }
    return res;
  };
  return `${getRand("abcdefghjkmnpqrstuvwxyz", 3)}-${getRand("23456789", 3)}`;
}

export {
  ROOM_CODE_PATTERN,
  NEW_ROOM_CODE_PATTERN,
  LEGACY_ROOM_CODE_PATTERN,
  normalizeRoomCode,
  isValidRoomCode,
} from "./room-code";

export function generateSecureId(prefix = ""): string {
  const rand = crypto.randomBytes(16).toString("hex");
  return prefix ? `${prefix}_${rand}` : rand;
}

export function generateSessionSecret(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function hashSessionSecret(secret: string): string {
  return crypto.createHash("sha256").update(secret).digest("hex");
}

export function verifySessionSecret(secret: string, hashed: string): boolean {
  const incomingHash = hashSessionSecret(secret);
  try {
    return crypto.timingSafeEqual(
      Buffer.from(incomingHash, "hex"),
      Buffer.from(hashed, "hex")
    );
  } catch {
    return false;
  }
}

