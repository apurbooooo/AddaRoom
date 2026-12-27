/**
 * Media source validation.
 *
 * Direct URLs are fetched by every participant's browser, so they must be
 * https-only, carry no embedded credentials, and must not point at
 * private/loopback/link-local/reserved hosts (intranet probing / IP leak).
 * Note: a public hostname that resolves (via DNS) to a private address
 * cannot be detected here without resolving it; the server never fetches
 * these URLs itself, so this is a browser-side exposure, not server SSRF.
 */

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

export function extractYouTubeVideoId(input: string): string | null {
  const value = input.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    // Exact host match only: "fakeyoutube.com" / "youtube.com.evil.test"
    // must not pass (the old endsWith check allowed the former).
    if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return null;
    const id = url.hostname.endsWith("youtu.be")
      ? url.pathname.slice(1).split("/")[0]
      : url.searchParams.get("v") || url.pathname.match(/\/(?:embed|shorts|live)\/([^/]+)/)?.[1];
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function isPrivateIpv4(host: string): boolean | null {
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return null;
  const [a, b] = parts.map(Number);
  if (parts.some((p) => Number(p) > 255)) return true; // malformed numeric host
  if (a === 0) return true; // "this host" / unspecified
  if (a === 10) return true; // private
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local (incl. cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 192 && b === 0) return true; // IETF special registry / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51) return true; // TEST-NET-2
  if (a === 203 && b === 0) return true; // TEST-NET-3
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT shared address space
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function isPrivateIpv6(host: string): boolean {
  // URL hostname for IPv6 includes brackets in some runtimes; strip them.
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "::1" || h === "::") return true; // loopback / unspecified
  if (h.startsWith("::ffff:")) {
    const mapped = h.slice("::ffff:".length);
    const v4 = isPrivateIpv4(mapped);
    if (v4 !== null) return v4;
    // Hex form ::ffff:7f00:1 — decode the last 32 bits.
    const groups = mapped.split(":");
    if (groups.length === 2) {
      const hi = parseInt(groups[0], 16);
      const lo = parseInt(groups[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        return isPrivateIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`) ?? true;
      }
    }
    return true;
  }
  const first = h.split(":")[0];
  const firstVal = first ? parseInt(first, 16) : 0;
  if ((firstVal & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((firstVal & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((firstVal & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (h.startsWith("2001:db8:") || h === "2001:db8::") return true; // documentation
  if (h.startsWith("64:ff9b:")) return true; // NAT64 well-known prefix
  return false;
}

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home", ".corp", ".intranet"];

export function isBlockedMediaHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost") return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  if (host.includes(":")) return isPrivateIpv6(host);
  const v4 = isPrivateIpv4(host);
  if (v4 !== null) return v4;
  // Single-label hostnames (no dot) resolve via search domains / mDNS —
  // treat as intranet names.
  if (!host.includes(".")) return true;
  return false;
}

export function validateDirectMediaUrl(input: string): { ok: true; url: string } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return { ok: false, reason: "Enter a valid https URL." };
  }
  if (url.protocol !== "https:") {
    return { ok: false, reason: "Use an https browser-playable media URL (http is not allowed)." };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "Media URLs with embedded credentials are not allowed." };
  }
  if (isBlockedMediaHost(url.hostname)) {
    return { ok: false, reason: "Media URLs pointing at private or local network addresses are not allowed." };
  }
  const filename = url.pathname.toLowerCase().split("/").pop() || "";
  const extension = filename.includes(".") ? filename.split(".").pop() : undefined;
  if (extension && !["mp4", "webm", "ogg", "ogv", "m4v", "mov"].includes(extension)) {
    return { ok: false, reason: "This URL does not look like a supported browser video file. The server must still provide a compatible video MIME type." };
  }
  return { ok: true, url: url.toString() };
}
