# AddaRoom

<div align="center">
  <h3><strong>Your Circle. Your Room. Your Adda.</strong></h3>
  <p>A private, free-first, open-source online hangout platform for 2–6 friends to watch, talk, share, and connect.</p>
</div>

---

## What is AddaRoom?

**AddaRoom** is an intimate, registration-free hangout application designed specifically for small friend groups. It brings together the warmth of a private voice hangout, a synchronized watch party, and clean screen-sharing with a signature **floating live chat overlay**.

- **No accounts**: No login, email, or account password. Enter a display name and pick an avatar from the built-in illustrated avatar catalog. (A room host can optionally set a **room password** for their room — see Features.)
- **Intimate group sizes**: Strict server-enforced capacities (2, 3, 4, or 6 people). Anyone with the room code can request to join, subject to the host's lock/password settings.
- **Free-first & open source**: Built with permissive open-source tools. No mandatory paid cloud subscriptions, no tracking, and no hidden credit cards.
- **Zero-cost remote production**: Production runs on remote free-tier cloud services (Vercel + Supabase + LiveKit Cloud). Your personal PC is strictly for local development and testing.
- **Neon identity**: Dark UI with neon cyan (`#27dfff`) / violet (`#a855f7`) brand accents.

---

## Features

- **Voice & video**: Powered by the LiveKit SFU with echo cancellation, noise suppression, and active-speaker detection. Camera/microphone can be chosen in the pre-join preview, the microphone can be switched in-room, and mobile devices get a camera-flip control.
- **Krisp noise cancellation**: Optional AI noise filter (lazy-loaded, with honest loading/unsupported/failed states) on top of the browser's built-in noise suppression.
- **Screen sharing**: Requested presets up to 1080p @ 30–60 FPS with adaptive streaming and shared system/tab audio where the browser supports it. Actual quality depends on device, browser, and network.
- **Floating chat overlay**: Chat normally in the side drawer, or float live semi-transparent messages over the shared screen with customizable position, opacity, and fade-out.
- **Watch party / media queue**: Queue YouTube videos (synced), Spotify/SoundCloud embeds (per-person playback), or direct HTTPS media URLs; playback state is server-authoritative so everyone stays together.
- **Reactions & raise hand**: Floating emoji reactions and a raise-hand indicator, sent over LiveKit data channels.
- **Host controls (server-authorized)**: Change the room title, lock/unlock entry, set or remove an optional **room password** (stored only as a bcrypt hash), mute participants, transfer the host role, and end the room for everyone.
- **Network stats**: Connection quality indicators (RTT, and packet loss / jitter / bitrate / resolution / FPS where the browser's WebRTC stats expose them).
- **Free-tier quota monitor**: Host controls show session duration and an *estimated* consumption (elapsed time × participants) with an advisory after 90 minutes. It is an estimate, not a provider meter. LiveKit Cloud Build's free tier is currently **5,000 participant-minutes and 50 GB downstream transfer per month** (checked 2026-11-06; see [docs/VERCEL_FREE_DEPLOYMENT.md](docs/VERCEL_FREE_DEPLOYMENT.md)).
- **Mobile-first responsive layout**: Touch controls, mobile chat drawer, and honest runtime detection for mobile browser screen-sharing limitations.
- **Ephemeral chat**: Chat messages and reactions travel over WebRTC data channels and are never stored in the database. Room/participant metadata (names, avatars, session-secret hashes, room-password hashes, media queue) is stored so rooms can function; see [docs/SECURITY.md](docs/SECURITY.md).
- **Security headers**: The app sends a Content-Security-Policy (scoped to LiveKit signaling, YouTube embeds, and Krisp workers/WASM), `frame-ancestors 'none'` / `X-Frame-Options: DENY`, `Permissions-Policy` limiting camera/microphone/display-capture to this origin, `nosniff`, a strict referrer policy, and HSTS — all from the single `next.config.mjs`.

---

## Architecture

```
                      ┌──────────────────────────────────────┐
                      │            Client Browser            │
                      │        (Mobile / Tablet / PC)        │
                      └───────┬──────────────────────┬───────┘
                              │                      │
             HTTPS API / HTML │                      │ WebRTC Media
              (Next.js App)   │                      │ (Audio/Video/Screen/Data)
                              ▼                      ▼
                     ┌─────────────────┐    ┌──────────────────────┐
                     │  Vercel Hobby   │    │  LiveKit Cloud Build │
                     │  (Next.js App)  │    │  (Managed SFU Media) │
                     └────────┬────────┘    └──────────────────────┘
                              │
               SQL Pool (6543)│
                              ▼
                     ┌─────────────────┐
                     │  Supabase Free  │
                     │  (Postgres DB)  │
                     └─────────────────┘
```

- **Frontend & API**: Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS, Lucide icons, hosted on **Vercel Hobby**.
- **Realtime media**: **LiveKit Cloud Build** (free tier: 5,000 participant-minutes & 50 GB downstream transfer/month, checked 2026-11-06 — quotas can change; verify with the provider) and the LiveKit Web SDK.
- **Database**: PostgreSQL with Drizzle ORM hosted on **Supabase Free** (transaction pooler on port 6543).

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for details.

---

## Local Development

Requirements: **Node.js ≥ 20** and **pnpm 10.34.10** (pinned via `packageManager`; run `corepack enable` once and pnpm will match automatically).

### 1. Clone & install

```bash
git clone https://github.com/apurbooooo/AddaRoom.git
cd AddaRoom
corepack enable
pnpm install
```

### 2. Configure environment

```bash
cp .env.example .env.local
```

Fill in the LiveKit values (a free LiveKit Cloud dev project works). Without `DATABASE_URL`, local development uses an automatic in-memory store; production refuses to start without a real database.

### 3. Run

```bash
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000).

### Checks

```bash
pnpm lint        # ESLint flat config (eslint.config.mjs)
pnpm typecheck   # tsc --noEmit
pnpm test        # Vitest unit tests
pnpm build       # production build
```

---

## Remote Production Deployment (Recommended)

Production runs remotely across free-tier managed providers:

1. **Supabase Free**: Create the schema (one path only — see the deployment guide) and copy the transaction-pooler connection string.
2. **LiveKit Cloud Build**: Create a free project at [cloud.livekit.io](https://cloud.livekit.io) and retrieve your keys.
3. **Vercel Hobby**: Connect the GitHub repository to Vercel and set the environment variables from `.env.example`.

Follow the complete step-by-step guide in [docs/PRODUCTION_DEPLOYMENT.md](docs/PRODUCTION_DEPLOYMENT.md) and the quota notes in [docs/VERCEL_FREE_DEPLOYMENT.md](docs/VERCEL_FREE_DEPLOYMENT.md).

---

## Self-Hosting (Optional)

Prefer your own server? The full stack (Next.js app, LiveKit SFU, Postgres, Caddy HTTPS) runs via Docker Compose on a remote VM. There are no default secrets — you generate them in `.env` first.

See [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md).

---

## Testing

Vitest unit tests cover the in-memory room store (capacity 2/3/4/6 and rejection beyond it, locking, expiry, host transfer), room-password hashing/verification, data-channel moderation authorization, input validation, media-queue authorization, and network-stats parsing:

```bash
pnpm test
```

Honest limits: there are currently **no live PostgreSQL or LiveKit integration tests and no browser E2E tests** — the production Postgres path and real two-device media need manual smoke testing. See [docs/TESTING.md](docs/TESTING.md).

---

## Documentation

- [Production Deployment Guide](docs/PRODUCTION_DEPLOYMENT.md)
- [Free Cloud Deployment & Quotas](docs/VERCEL_FREE_DEPLOYMENT.md)
- [System Architecture](docs/ARCHITECTURE.md)
- [Self-Hosting (Docker Compose)](docs/SELF_HOSTING.md)
- [Mobile Limitations & Fallbacks](docs/MOBILE_LIMITATIONS.md)
- [Security & Privacy](docs/SECURITY.md)
- [Testing Guide](docs/TESTING.md)
- [Contributing](CONTRIBUTING.md)

---

## License

Released under the [MIT License](LICENSE).
