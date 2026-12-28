/**
 * Room codes.
 *
 * New rooms get a short, easy-to-type code: 3 letters + hyphen + 3 digits,
 * e.g. "kap-729". Both alphabets exclude look-alike characters (no i/l/o,
 * no 0/1) so a code read aloud or copied by hand is hard to get wrong.
 * Space: 23^3 x 8^3 = ~6.2M codes. That is far less than the old 5-5
 * format (~49 bits), so guessing resistance leans on the existing rate
 * limits (join 20/15min/IP, room lookup 120/15min/IP) plus optional room
 * password/lock — acceptable for a friends-only room, and uniqueness is
 * enforced by the DB unique constraint with collision retry on create.
 *
 * Legacy 5-5 codes (pre-2026-12-28 rooms/links/QRs) remain valid forever.
 */
export const NEW_ROOM_CODE_PATTERN =
  /^[abcdefghjkmnpqrstuvwxyz]{3}-[23456789]{3}$/;

export const LEGACY_ROOM_CODE_PATTERN =
  /^[23456789abcdefghjkmnpqrstuvwxyz]{5}-[23456789abcdefghjkmnpqrstuvwxyz]{5}$/;

/** Any code that may exist: new short format or legacy 5-5 format. */
export const ROOM_CODE_PATTERN =
  /^(?:[abcdefghjkmnpqrstuvwxyz]{3}-[23456789]{3}|[23456789abcdefghjkmnpqrstuvwxyz]{5}-[23456789abcdefghjkmnpqrstuvwxyz]{5})$/;

/**
 * Normalize user-supplied code; null if malformed.
 * Forgiving about how people actually type: any case, surrounding/inner
 * spaces, en/em dashes, and a missing hyphen ("kap729", "kap 729").
 */
export function normalizeRoomCode(input: string): string | null {
  let clean = input.trim().toLowerCase().replace(/[–—]/g, "-").replace(/\s+/g, "");
  if (!clean.includes("-")) {
    if (/^[abcdefghjkmnpqrstuvwxyz]{3}[23456789]{3}$/.test(clean)) {
      clean = `${clean.slice(0, 3)}-${clean.slice(3)}`;
    } else if (/^[23456789abcdefghjkmnpqrstuvwxyz]{10}$/.test(clean)) {
      clean = `${clean.slice(0, 5)}-${clean.slice(5)}`;
    }
  }
  return ROOM_CODE_PATTERN.test(clean) ? clean : null;
}

export function isValidRoomCode(input: string): boolean {
  return normalizeRoomCode(input) !== null;
}
