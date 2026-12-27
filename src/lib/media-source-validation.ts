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
  // The add-media dialog historically rewrote YouTube links to the
  // privacy-enhanced embed host before sending them to the server, which
  // then rejected its own client's URL. Accept it (exact match only).
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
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


const SPOTIFY_HOSTS = new Set(["open.spotify.com", "play.spotify.com"]);
const SPOTIFY_KINDS = new Set(["track", "album", "playlist", "episode", "show", "artist"]);

export interface SpotifySource { kind: string; id: string; canonicalUrl: string; embedUrl: string }

/** Parse a Spotify share URL (open.spotify.com[/intl-xx]/track/<22-char id>). */
export function parseSpotifyUrl(input: string): SpotifySource | null {
  try {
    const url = new URL(input.trim());
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (!SPOTIFY_HOSTS.has(url.hostname.toLowerCase())) return null;
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments[0]?.startsWith("intl-")) segments.shift();
    const [kind, id] = segments;
    if (!kind || !SPOTIFY_KINDS.has(kind) || !id || !/^[A-Za-z0-9]{22}$/.test(id)) return null;
    return {
      kind,
      id,
      canonicalUrl: `https://open.spotify.com/${kind}/${id}`,
      embedUrl: `https://open.spotify.com/embed/${kind}/${id}?utm_source=generator`,
    };
  } catch {
    return null;
  }
}

const SOUNDCLOUD_HOSTS = new Set(["soundcloud.com", "www.soundcloud.com", "m.soundcloud.com"]);
// First path segments that are SoundCloud site pages, not artist profiles.
const SOUNDCLOUD_RESERVED = new Set([
  "discover", "upload", "you", "stream", "search", "settings", "pages",
  "mobile", "charts", "tags", "people", "messages", "notifications",
  "imprint", "terms-of-use", "cookie-policy", "jobs", "press",
]);

export interface SoundCloudSource { canonicalUrl: string; embedUrl: string }

/** Parse a SoundCloud track/set URL (soundcloud.com/<artist>/<track|sets/name>). */
export function parseSoundCloudUrl(input: string): SoundCloudSource | null {
  try {
    const url = new URL(input.trim());
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (!SOUNDCLOUD_HOSTS.has(url.hostname.toLowerCase())) return null;
    const segments = url.pathname.split("/").filter(Boolean);
    const slug = /^[a-z0-9][a-z0-9_-]*$/i;
    const isTrack = segments.length === 2;
    const isSet = segments.length === 3 && segments[1] === "sets";
    if (!isTrack && !isSet) return null;
    if (!segments.every((segment) => slug.test(segment))) return null;
    if (SOUNDCLOUD_RESERVED.has(segments[0].toLowerCase())) return null;
    const canonicalUrl = `https://soundcloud.com/${segments.join("/")}`;
    return {
      canonicalUrl,
      embedUrl:
        `https://w.soundcloud.com/player/?url=${encodeURIComponent(canonicalUrl)}` +
        `&color=%2322d3ee&auto_play=false&hide_related=true&show_comments=false&show_user=true&visual=false`,
    };
  } catch {
    return null;
  }
}

export type DetectedMediaSource =
  | { sourceType: "youtube" | "spotify" | "soundcloud"; canonicalUrl: string }
  | { sourceType: "direct"; canonicalUrl: string }
  | { sourceType: null; reason: string };

/**
 * Detect what a pasted link is, whichever tab it was pasted into, so a
 * YouTube/Spotify/SoundCloud link is never sent down the direct-file path
 * (where it would be rejected or queued as an unplayable "video file").
 */
export function detectMediaSource(input: string): DetectedMediaSource {
  const value = input.trim();
  const youtubeId = extractYouTubeVideoId(value);
  if (youtubeId) {
    return { sourceType: "youtube", canonicalUrl: `https://www.youtube.com/watch?v=${youtubeId}` };
  }
  const spotify = parseSpotifyUrl(value);
  if (spotify) return { sourceType: "spotify", canonicalUrl: spotify.canonicalUrl };
  const soundcloud = parseSoundCloudUrl(value);
  if (soundcloud) return { sourceType: "soundcloud", canonicalUrl: soundcloud.canonicalUrl };
  // A link on a known provider host that didn't parse is a malformed
  // provider link, not a direct file — say so instead of queueing a page.
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== "https:" && (YOUTUBE_HOSTS.has(host) || SPOTIFY_HOSTS.has(host) || SOUNDCLOUD_HOSTS.has(host))) {
      return { sourceType: null, reason: "Use the https version of that link." };
    }
    if (YOUTUBE_HOSTS.has(host)) {
      return { sourceType: null, reason: "That YouTube link doesn't contain a valid video ID. Paste a watch, youtu.be, Shorts, or Music link." };
    }
    if (SPOTIFY_HOSTS.has(host) || host.endsWith(".spotify.com")) {
      return { sourceType: null, reason: "That Spotify link isn't a track, album, playlist, episode, show, or artist link we can queue." };
    }
    if (SOUNDCLOUD_HOSTS.has(host) || host.endsWith(".soundcloud.com")) {
      return { sourceType: null, reason: "That SoundCloud link isn't a track or set link we can queue. Paste the full soundcloud.com track URL." };
    }
  } catch {
    return { sourceType: null, reason: "Enter a valid https URL." };
  }
  const direct = validateDirectMediaUrl(value);
  if (!direct.ok) return { sourceType: null, reason: direct.reason };
  return { sourceType: "direct", canonicalUrl: direct.url };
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
  const host = url.hostname.toLowerCase();
  if (YOUTUBE_HOSTS.has(host) || SPOTIFY_HOSTS.has(host) || SOUNDCLOUD_HOSTS.has(host)) {
    return { ok: false, reason: "That is a YouTube, Spotify, or SoundCloud page link, not a direct video file. Paste it in the YouTube / Music tab and it will be queued as an embed." };
  }
  // Lookalike provider hosts (fakeyoutube.com, youtube.com.evil.test) must
  // not slip through as extensionless "direct" media either.
  if (/youtube|youtu\.be|spotify|soundcloud/.test(host)) {
    return { ok: false, reason: "That link's domain only looks like YouTube, Spotify, or SoundCloud — it isn't. Check the link and try again." };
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
