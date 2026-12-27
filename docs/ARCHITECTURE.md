# AddaRoom System Architecture

## Overview

AddaRoom is a **free-first, open-source, mobile-first WebRTC hangout application** for small groups of 2 to 6 people. Brand identity: dark UI with neon cyan `#27dfff` / violet `#a855f7` accents.

```
                              ┌──────────────────────────┐
                              │     Client Browser       │
                              │  (Next.js / LiveKit SDK) │
                              └─────┬──────────────┬─────┘
                                    │              │
                   HTTPS / JSON API │              │ WebRTC (UDP/TCP)
                   (Room management,│              │ Audio / Video /
                    Anonymous Auth) │              │ Screen / Data Packets
                                    ▼              ▼
                     ┌──────────────────┐    ┌──────────────────────┐
                     │     Next.js      │    │ LiveKit Media Server │
                     │ Application Node │    │    (Open Source)     │
                     └─────────┬────────┘    └──────────────────────┘
                               │
               SQL Pool (Auth, │
               Capacity Locks) │
                               ▼
                     ┌──────────────────┐
                     │ PostgreSQL DB /  │
                     │  Memory Fallback │
                     └──────────────────┘
```

---

## 1. Realtime Media: Selective Forwarding Unit (SFU)

Unlike peer-to-peer (P2P) mesh architectures where each participant sends N-1 video streams to every other participant, AddaRoom leverages **LiveKit** as an SFU:

- Each participant uploads their audio and video stream once.
- The LiveKit SFU routes tracks to subscribers according to viewport needs and bandwidth.
- Adaptive streaming / simulcast and dynacast preserve audio quality and reduce packet loss on weaker connections.
- Optional **Krisp** AI noise cancellation runs client-side (lazy-loaded WASM/worker) on the microphone track, with browser noise suppression as the baseline.
- Camera/microphone are selectable in the pre-join preview; the microphone can be switched in-room and mobile gets camera flip. Network stats (RTT, plus loss/jitter/bitrate/resolution/FPS where exposed) come from WebRTC `getStats()`.

---

## 2. Realtime Data Layer & Screen Chat Overlay

- Chat messages, emoji reactions, typing indicators, raise-hand, and host actions are transmitted through **LiveKit realtime data packets** over WebRTC data channels. Host-command packets are verified against the authenticated sender identity.
- Zero extra WebSocket server overhead or database write traffic for ephemeral chats and reactions; chat is **not persisted**.
- The **floating chat overlay** renders incoming messages as translucent bubbles over the shared screen in DOM space without modifying or re-encoding the video.

## 3. Media Queue / Watch Party

- Participants queue **YouTube** videos (embedded via the privacy-enhanced `youtube-nocookie.com` host) or **direct HTTPS media URLs** (validated server-side).
- Queue items and playback state live in PostgreSQL; playback changes are server-authoritative with optimistic-concurrency versioning so all clients stay in sync. Polling reconciles local players with the server state.

---

## 4. Database & Capacity Management

- **Database**: PostgreSQL with Drizzle ORM (Supabase Free in the managed deployment; the in-memory store is development/test only and production refuses to start without `DATABASE_URL`).
- **Strict capacity enforcement**: exactly 2, 3, 4, or 6 people, enforced in Postgres transactions using a room row lock (`SELECT ... FOR UPDATE`) to prevent concurrent-join races. Joins beyond capacity are rejected with 409 Conflict (`ROOM_FULL`).
- Stored data: room metadata (title, capacity, lock state, expiry), participant display names/avatars/roles, **SHA-256 hashes of session secrets**, **bcrypt hashes of optional room passwords**, media-queue items/playback state, and rate-limit buckets. Rooms expire logically after 24 hours; operators must ensure expired data is purged on a schedule (see PRODUCTION_DEPLOYMENT.md).

---

## 5. Security & Anonymous Session Model

1. **No user registration**: no account passwords, emails, or phone numbers are stored. A host may optionally set a **room password**; only its bcrypt hash is stored and it is verified server-side on join.
2. **Cryptographic session secret**: on room creation or join, the server generates a cryptographically random 256-bit session secret.
3. **Hash at rest**: the server stores only the SHA-256 hash of the session secret and compares with `crypto.timingSafeEqual`.
4. **Server-side host authorization**: administrative actions (end, lock, title, password, mute, transfer, kick) require the host session secret and are authenticated by the server.
5. **LiveKit access tokens**: minted by the Next.js backend with a **2-hour TTL** and role-scoped permissions (`canPublish`, `canPublishData`, `roomAdmin` for the host). Kicking a participant disconnects them from LiveKit and revokes their token timestamp.
6. **Security headers**: a single `next.config.mjs` sends CSP (scoped to the configured LiveKit signaling host, YouTube embeds, Krisp workers/WASM, `blob:`/`data:` images), `frame-ancestors 'none'`, `Permissions-Policy: camera=(self), microphone=(self), display-capture=(self)`, `nosniff`, referrer policy, and HSTS. There must only ever be one `next.config.*` file — Next.js loads just one and ignores the rest.

See [SECURITY.md](SECURITY.md) for the full model and rate limits.
