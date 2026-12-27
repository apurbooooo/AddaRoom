# AddaRoom Plan

Current-state plan. (This file previously held a stale frontend-redesign
brief mandating a lime `#BBFB2B` identity; that direction was superseded
by the neon cyan/violet identity now in code and the brief is retired.)

## Product

Registration-free private hangout rooms for 2–6 friends: voice/video,
screen sharing with a floating chat overlay, a synchronized media queue
(YouTube / direct HTTPS media), reactions, and server-authorized host
controls including an optional room password. No accounts, no tracking,
free-first infrastructure.

## Brand

- Dark background, warm-white primary text, muted grey secondary text.
- Neon cyan `#27dfff` (primary) / violet `#a855f7` (secondary) accents,
  glassy dark surfaces, soft borders, restrained glow.
- Illustrated SVG avatar catalog; respect `prefers-reduced-motion`,
  comfortable touch targets, and readable contrast.

## Architecture (summary)

- Next.js 15 / React 19 / TypeScript / Tailwind on Vercel Hobby.
- LiveKit (Cloud Build free tier, or self-hosted via Docker Compose) as
  the WebRTC SFU; chat/reactions/typing travel over data channels and are
  not persisted.
- PostgreSQL (Supabase Free) via Drizzle ORM for room/participant
  metadata, capacity enforcement with row locks, bcrypt room-password
  hashes, session-secret hashes, and the media queue.
- LiveKit access tokens are minted server-side with a **2-hour TTL** and
  role-scoped permissions.
- Single `next.config.mjs` sends CSP + security headers;
  `Permissions-Policy` limits camera/microphone/display-capture to the
  app origin.

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md),
[docs/SECURITY.md](docs/SECURITY.md).

## Deployment modes

1. **Managed free tiers (primary)**: Vercel + Supabase + LiveKit Cloud —
   see docs/PRODUCTION_DEPLOYMENT.md and docs/VERCEL_FREE_DEPLOYMENT.md.
2. **Self-hosted VM (optional)**: Docker Compose + Caddy, generated
   secrets only, no defaults — see docs/SELF_HOSTING.md.

## Roadmap

See [TODO.md](TODO.md). Headlines: two-device E2E verification, live
Postgres integration tests, retention/cleanup verification, lint-warning
burn-down, accessibility pass, staged dependency majors.

## Working agreements

- Node ≥ 20, pnpm pinned via `packageManager` (corepack).
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` green before
  merging; distinguish code checks from browser/device checks in PRs.
- Never commit secrets; production must fail closed without real
  `DATABASE_URL`, LiveKit credentials, and `RATE_LIMIT_SECRET`.
