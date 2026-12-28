import { normalizeRoomCode } from "./room-code";

/**
 * Extract an AddaRoom room code from a scanned QR payload.
 * Accepts a bare code ("kap-729", or legacy "abc23-def45") or a join/room
 * URL from any host (so a QR generated on the live site also works on a
 * preview deployment). Returns null for anything else.
 */
export function parseRoomCodeFromQr(payload: string): string | null {
  const trimmed = payload.trim();
  if (!trimmed) return null;

  const bare = normalizeRoomCode(trimmed);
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
      return normalizeRoomCode(decodeURIComponent(segments[i + 1]));
    }
  }
  return null;
}
