/**
 * Single Next.js config for AddaRoom.
 *
 * Previously both next.config.mjs and next.config.ts existed; Next.js loads
 * only one (the .mjs won), so the security headers in the .ts file were
 * never sent. Everything now lives here — do not add a second config file.
 */

// Derive the LiveKit origin from the public URL configured at build time so
// CSP can allow exactly that signaling endpoint (LiveKit Cloud, or a
// self-hosted wss://your-domain/livekit) instead of any wss: host.
function liveKitConnectSources() {
  const sources = new Set([
    // LiveKit Cloud projects (also covers builds where the env var is only
    // present at runtime, e.g. a misconfigured deploy).
    "https://*.livekit.cloud",
    "wss://*.livekit.cloud",
  ]);
  const raw = process.env.NEXT_PUBLIC_LIVEKIT_URL || process.env.LIVEKIT_URL;
  if (raw) {
    try {
      const url = new URL(raw);
      const host = url.host;
      if (url.protocol === "wss:" || url.protocol === "https:") {
        sources.add(`wss://${host}`);
        sources.add(`https://${host}`);
      } else if (url.protocol === "ws:" || url.protocol === "http:") {
        // Local development / local Docker only.
        sources.add(`ws://${host}`);
        sources.add(`http://${host}`);
      }
    } catch {
      // Malformed env value: fall back to the LiveKit Cloud sources above.
    }
  }
  return [...sources].join(" ");
}

const contentSecurityPolicy = [
  "default-src 'self'",
  // Next.js inline bootstrap scripts need 'unsafe-inline' (no nonce setup);
  // 'wasm-unsafe-eval' is required by the Krisp noise-filter WASM module;
  // blob: in script-src is required because Chrome governs AudioWorklet
  // addModule(blob:) by script-src (Krisp fails WORKLET_NOT_SUPPORTED
  // without it, despite worker-src allowing blob:);
  // the YouTube IFrame API is loaded from youtube.com for the watch party;
  // va.vercel-scripts.com covers Vercel Analytics/Speed Insights if enabled.
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: https://www.youtube.com https://va.vercel-scripts.com",
  "style-src 'self' 'unsafe-inline'",
  // Avatars/icons are same-origin; QR codes and canvas snapshots use
  // data:/blob:; YouTube thumbnails come from ytimg.com.
  "img-src 'self' data: blob: https://i.ytimg.com https://*.ytimg.com",
  // Direct-media queue items are user-supplied HTTPS video URLs, so media
  // must allow https: (URLs are validated server-side before queueing).
  "media-src 'self' blob: data: https:",
  "font-src 'self' data:",
  // API calls are same-origin; LiveKit signaling is wss/https to the
  // configured host; Krisp fetches its model/encoder assets from
  // integrations.livekit.io (without this, enabling Krisp fails with
  // NetworkError) and runs workers from blob:; Vercel vitals
  // endpoint is allowed for Speed Insights if enabled.
  `connect-src 'self' blob: data: ${liveKitConnectSources()} https://integrations.livekit.io https://vitals.vercel-insights.com`,
  // Watch-party embeds: YouTube (privacy-enhanced host), Spotify, SoundCloud.
  "frame-src https://www.youtube.com https://www.youtube-nocookie.com https://open.spotify.com https://w.soundcloud.com",
  // Krisp noise filter runs in a worker created from a blob: URL.
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "manifest-src 'self'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    // Camera/mic/screen-share are for this origin only — never delegate
    // them to embedded third-party frames. Unused powerful features off.
    value: [
      "camera=(self)",
      "microphone=(self)",
      "display-capture=(self)",
      "fullscreen=(self)",
      "picture-in-picture=(self)",
      "geolocation=()",
      "payment=()",
      "usb=()",
      "serial=()",
      "bluetooth=()",
      "midi=()",
    ].join(", "),
  },
  {
    key: "Strict-Transport-Security",
    // No `preload`: that is effectively irreversible and must be an
    // explicit operator decision for their domain. Browsers ignore HSTS
    // received over plain HTTP (local dev), so this is safe to always send.
    value: "max-age=63072000; includeSubDomains",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  // Our pages/assets are not meant to be embedded cross-origin. (COEP is
  // deliberately NOT set: require-corp would break the YouTube/Spotify/
  // SoundCloud watch-party embeds, which send no CORP headers.)
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Use standalone output for Docker containers, standard output for Vercel.
  output: process.env.BUILD_STANDALONE === "true" ? "standalone" : undefined,
  reactStrictMode: true,
  poweredByHeader: false,
  // Lint runs separately (`pnpm lint`, flat config in eslint.config.mjs);
  // don't duplicate it (and its failure modes) inside `next build`.
  eslint: { ignoreDuringBuilds: true },
  typescript: { ignoreBuildErrors: false },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
      {
        // Cache manifest and icons aggressively in browsers.
        source: "/manifest.json",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, stale-while-revalidate=604800",
          },
          { key: "Content-Type", value: "application/manifest+json" },
        ],
      },
      {
        source: "/logos/(.*)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=2592000, immutable",
          },
        ],
      },
      {
        source: "/avatars/(.*)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=2592000, immutable",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
