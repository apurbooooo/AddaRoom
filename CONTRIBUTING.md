# Contributing to AddaRoom

Thank you for your interest in contributing to **AddaRoom**!

AddaRoom is committed to a **free-first and open-source strategy**. Our mission is to keep infrastructure and operational costs at zero for friend groups, developers, and self-hosters.

---

## Code of Conduct

1. Be friendly, respectful, and constructive.
2. Keep the user experience private, lightweight, and accessible.
3. Respect privacy: never introduce mandatory accounts, telemetry, user tracking, or third-party ads.

---

## Development Setup

Requirements: **Node.js ≥ 20** and **pnpm 10.34.10** (pinned in `package.json` via `packageManager`).

1. **Clone the repository**:
   ```bash
   git clone https://github.com/apurbooooo/AddaRoom.git
   cd AddaRoom
   ```

2. **Install dependencies** (corepack provides the pinned pnpm):
   ```bash
   corepack enable
   pnpm install
   ```

3. **Configure environment**:
   ```bash
   cp .env.example .env.local
   ```
   Fill in LiveKit values (a free LiveKit Cloud dev project works). Without `DATABASE_URL`, local dev uses an in-memory store. Never commit a filled-in env file.

4. **(Optional) Start local Postgres + LiveKit with Docker Compose**:
   Compose has no default secrets, so create `.env` with generated values first (see [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md)), then:
   ```bash
   docker compose up -d postgres livekit
   ```

5. **Run the dev server**:
   ```bash
   pnpm dev
   ```

6. **Run the checks** before opening a PR:
   ```bash
   pnpm lint        # ESLint flat config; warnings are OK, errors are not
   pnpm typecheck   # tsc --noEmit
   pnpm test        # Vitest unit tests
   pnpm build       # production build
   ```

---

## Core Guidelines

- **No paid mandatory dependencies**: Features must never require paid cloud platforms, proprietary video APIs, or credit cards.
- **Strict capacity limits**: Respect the 2, 3, 4, and 6 participant limits with atomic database enforcement.
- **No secrets in git**: No credentials, tokens, or filled-in `.env*` files — placeholders only in `.env.example`.
- **Docs move with code**: Update README/docs in the same PR when behavior, quotas, or setup steps change. Token TTL is 2 hours; brand is neon cyan `#27dfff` / violet `#a855f7`.
- **Mobile first**: Verify UI changes across mobile portrait/landscape and desktop; keep touch targets ≥ 44px where practical.
- **Honest testing claims**: Say which checks actually ran (unit tests vs. browser vs. real devices). There are no live Postgres/LiveKit integration or E2E tests yet — see [docs/TESTING.md](docs/TESTING.md).
