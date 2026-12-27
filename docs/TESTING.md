# Testing Guide

AddaRoom uses **Vitest** unit tests plus ESLint and TypeScript checks. Be precise about coverage: the suite exercises logic against the **in-memory store** and pure modules. There are currently **no live PostgreSQL integration tests, no live LiveKit integration tests, and no browser E2E tests**, so the production Postgres path and real two-device media still need manual smoke testing.

---

## Running Checks

```bash
pnpm lint        # ESLint 9 flat config (eslint.config.mjs); next lint is gone
pnpm typecheck   # tsc --noEmit
pnpm test        # Vitest, single run
pnpm test:watch  # Vitest watch mode
pnpm build       # production build (dummy env is enough for a compile check)
```

Lint policy: Next.js core-web-vitals + TypeScript rules; real-bug rules are errors, while `any`/unused-vars are warnings (exit code stays 0) until the warning count is burned down.

---

## What the Unit Tests Cover

- **Room lifecycle (in-memory store)**: room creation with unpredictable codes (`xxxxx-xxxxx`, ~49.5 bits), host association with hashed session credentials, 24-hour expiry, ended/locked rooms rejecting joins.
- **Strict capacity (2, 3, 4, 6)**: full rooms reject further joins (including concurrent-join races against the memory store); cross-room host transfer is rejected.
- **Room passwords**: bcrypt set/verify/clear, wrong-password rejection.
- **Sessions**: valid session secrets resume participants; invalid/kicked sessions are rejected; constant-time verification path.
- **Data-channel authorization**: host-command packets are accepted only from the verified host identity (or server topic), with consistency checks.
- **Media queue**: add/remove/playback authorization and optimistic-concurrency behavior against the in-memory queue store; YouTube/direct-URL source validation.
- **Input validation**: Zod schemas for titles, display names, capacities, avatar allowlist, and route-level 400s.
- **Rate limiting**: bucket behavior (mocked/in-memory), IP HMAC hashing.
- **Network stats / telemetry parsing** and screen-share capture presets (requested 1080p/30, 1080p/60, Auto).

## Known Gaps (do not over-claim)

- No tests against a real PostgreSQL database (row-lock capacity, pooler behavior, migrations) — the exact path production uses.
- No LiveKit token mint/verify integration tests and no live SFU tests; token TTL (2h) and grants are only checked indirectly.
- Almost no HTTP route tests (host 403s, password join over HTTP, 429s are largely untested at the route layer).
- No component/DOM tests and no Playwright E2E; two-participant sync, real mic/camera, and screen share require manual two-device testing.
- Some older tests simulate logic locally instead of importing app code; treat their pass status accordingly and prefer replacing them with tests of real modules.

When reporting results, state which of lint/typecheck/unit/build/browser/device checks actually ran.
