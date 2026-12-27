# Security & Privacy Model

AddaRoom keeps host authorization and room capacity checks on the server and uses an **ephemeral-first privacy model**.

---

## 1. Anonymous Sessions & Room Passwords

- **No user accounts**: no account passwords, emails, or personal identification are stored.
- **Optional room passwords**: a host may set a password for their room. Only a **bcrypt hash** of the room password is stored in the database — never the plaintext — and it is verified server-side when someone joins. Removing the password clears the hash.
- **Random participant IDs and room codes**: room codes carry about 49.5 bits of randomness with unbiased character selection.
- **Session-secret hashing**: when a user creates or joins a room, a 256-bit random session secret is generated. Only its SHA-256 hash is saved in the database.
- **Constant-time verification**: session-secret authentication uses `crypto.timingSafeEqual` to prevent side-channel timing attacks.
- **Client storage caveat**: the browser keeps the session (including the secret) in `localStorage` so refresh/rejoin works without accounts. Anyone with access to that browser profile can resume the session until the room expires — treat shared devices accordingly.

---

## 2. Server-Enforced Host Privilege

The client browser is never trusted to assert host privileges:

- Host actions (lock, title, password, moderate, transfer, end) require `participantId` and `sessionSecret`.
- The server validates that the session matches the room's registered host before executing.
- Non-host users attempting administrative requests receive HTTP 403 Forbidden.
- Host-command data-channel packets (kick, room-ended, etc.) are checked against the authenticated LiveKit sender identity on receivers.

---

## 3. Media Tokens

- LiveKit JWT access tokens are signed on the server with a **2-hour TTL** — long enough not to expire mid-session, short enough to bound stale-token exposure.
- Permissions (`canPublish`, `canPublishData`, `roomAdmin`) are granted strictly based on verified database roles.
- When a participant is removed by the host, the server disconnects them from LiveKit (`removeParticipant`) and revokes tokens issued before that moment.

---

## 4. Atomic Capacity Enforcement

- Room capacity limits (2, 3, 4, 6) are enforced in Postgres transactions using a room row lock (`SELECT ... FOR UPDATE`). The in-memory development store checks and inserts synchronously within a process.
- Concurrent join requests cannot exceed maximum room limits.

## 5. Room-Code Guessing & Rate Limits

Room creation is limited to 5 requests and room joins to 20 requests per 15 minutes per client address. PostgreSQL deployments share these limits across app instances; the in-memory development store limits only within its process. Client IPs are HMAC-hashed with `RATE_LIMIT_SECRET` before storage. Set a unique `RATE_LIMIT_SECRET`, and make sure the app trusts client-IP headers only from your configured proxy (on Vercel, the platform sets them; self-hosted, Caddy is the only public entry point and the app port is loopback-bound).

## 6. Browser Security Headers

The app sends, from the single `next.config.mjs`:

- **Content-Security-Policy** scoped to the app origin, the configured LiveKit signaling host (`wss:`/`https:`), YouTube embed/API hosts, Krisp workers/WASM (`worker-src blob:`, `'wasm-unsafe-eval'`), and `blob:`/`data:` images. Direct-media queue playback allows `https:` media (URLs are validated server-side).
- `frame-ancestors 'none'` and `X-Frame-Options: DENY` (the app cannot be framed).
- `Permissions-Policy: camera=(self), microphone=(self), display-capture=(self)` — capture devices are never delegated to embedded third-party frames; unused powerful features are disabled.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, HSTS (`max-age=63072000; includeSubDomains`, no preload), and no `X-Powered-By` header.

## 7. Production Secrets & Storage

- Production refuses to initialize without `DATABASE_URL`, LiveKit credentials, and a unique rate-limit secret; development credentials are not accepted in production.
- Self-hosting has **no default secrets**: `docker-compose.yml` fails fast if required secrets are missing, Postgres is loopback-only, and LiveKit keys are injected from `.env` (never committed in `livekit.yaml`). See [SELF_HOSTING.md](SELF_HOSTING.md).
- The database stores anonymous names, avatars, room metadata, session-secret hashes, room-password bcrypt hashes, and media-queue items. Chat and reactions are sent over LiveKit data channels and are not persisted by AddaRoom.
- If you use Supabase, enable Row Level Security with no anon/authenticated policies (the app connects directly to Postgres and does not use PostgREST/anon keys), so a leaked anon key cannot read room data. See [PRODUCTION_DEPLOYMENT.md](PRODUCTION_DEPLOYMENT.md).

---

## 8. Ephemeral Media & Data

- Chat messages and reactions are exchanged over WebRTC data channels via the LiveKit SFU.
- Chat messages are **not** persisted to disk or databases. Rooms expire after 24 hours; operators should purge expired rows on a schedule so metadata does not accumulate indefinitely.
