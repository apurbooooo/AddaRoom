const ROOM_CODE_PATTERN = /^[a-z0-9]{5}-[a-z0-9]{5}$/;

function normalizeCode(value: string): string | null {
  const clean = value.trim().toLowerCase().replace(/[–—]/g, "-");
  return ROOM_CODE_PATTERN.test(clean) ? clean : null;
}

/**
 * Extract an AddaRoom room code from a scanned QR payload.
 * Accepts a bare code ("a1b2c-d3e4f") or a join/room URL from any host
 * (so a QR generated on the live site also works on a preview deployment).
 * Returns null for anything else.
 */
export function parseRoomCodeFromQr(payload: string): string | null {
  const trimmed = payload.trim();
  if (!trimmed) return null;

  const bare = normalizeCode(trimmed);
  if (bare) return bare;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;

  const segments = url.pathname.split("/").filter(Boolean);
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (segments[i] === "join" || segments[i] === "room") {
      return normalizeCode(decodeURIComponent(segments[i + 1]));
    }
  }
  return null;
}
