# AddaRoom — Production Deployment Guide (Vercel + Supabase + LiveKit Cloud)

This is the **primary production architecture** for AddaRoom.

> [!IMPORTANT]
> **No personal PC as server**: your computer is for coding, local testing, and git. Production runs on remote managed cloud infrastructure and stays online 24/7.

---

## Architecture Overview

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

---

## 1. Provider Quotas & Free-Tier Rules

Quotas change; the numbers below were checked against provider documentation on **2026-11-06** (see [VERCEL_FREE_DEPLOYMENT.md](VERCEL_FREE_DEPLOYMENT.md)) — re-verify before relying on them.

| Service | Free Tier Allowance | What AddaRoom Consumes |
|---------|---------------------|------------------------|
| **Vercel Hobby** | Free personal-use plan with usage limits | Static pages & serverless API routes |
| **Supabase Free** | 500 MB database, 5 GB egress, up to 2 active projects | Small room metadata tables |
| **LiveKit Cloud Build** | **5,000 participant-minutes** and 50 GB downstream transfer / month | 2–6 friend hangouts (media & data channels) |

> [!NOTE]
> **Inactivity policy**: free Supabase projects may pause after about a week of zero database activity. Restore from the Supabase dashboard if that happens.

---

## 2. Step 1: Set Up the Supabase Database

1. Create a project at [supabase.com](https://supabase.com) in the region closest to your friend group.
2. Create the schema using **one** of these paths — do not run both, or the two definitions can drift:
   - **Migrations (preferred)**: set `DATABASE_URL` locally to a direct/session connection string for the project and run `pnpm db:migrate`.
   - **SQL paste**: copy [`supabase/schema.sql`](../supabase/schema.sql) into the Supabase SQL Editor and run it.
   After either path, confirm the expected tables exist and that re-running your chosen path is a no-op (idempotent) before deploying app changes that need new columns.
3. **Enable Row Level Security** on the app tables with **no policies for `anon`/`authenticated`**. AddaRoom connects directly to Postgres with the database credentials and never uses PostgREST or the anon key, so RLS-with-no-policies blocks API-key access to room data without affecting the app. Verify a request with the anon key cannot read the tables.
4. Get the connection string: Supabase **Connect** → **Transaction pooler** (port `6543`) URI, with `sslmode=require`:
   ```text
   postgres://postgres.[YOUR_PROJECT_REF]:[YOUR_DB_PASSWORD]@aws-0-[REGION].pooler.supabase.com:6543/postgres?sslmode=require
   ```

## 3. Step 2: Set Up LiveKit Cloud

1. Create a project at [cloud.livekit.io](https://cloud.livekit.io).
2. In **Settings > Keys**, create an API key and note:
   - WebSocket URL: `wss://[YOUR_PROJECT].livekit.cloud`
   - HTTP API URL: `https://[YOUR_PROJECT].livekit.cloud`
   - API key and API secret.

## 4. Step 3: Deploy to Vercel

1. Push the repository to GitHub (`https://github.com/apurbooooo/AddaRoom.git` for the upstream repo) and import it in [vercel.com](https://vercel.com).
2. Set these environment variables (production refuses to start without them — fail-closed by design):

| Key | Value | Description |
|-----|-------|-------------|
| `DATABASE_URL` | Transaction-pooler URI above | Supabase Postgres |
| `LIVEKIT_URL` | `https://[YOUR_PROJECT].livekit.cloud` | LiveKit server HTTP API URL |
| `NEXT_PUBLIC_LIVEKIT_URL` | `wss://[YOUR_PROJECT].livekit.cloud` | Browser WebRTC WebSocket URL (inlined at build) |
| `LIVEKIT_API_KEY` | From LiveKit Cloud | API key |
| `LIVEKIT_API_SECRET` | From LiveKit Cloud | API secret — never commit |
| `RATE_LIMIT_SECRET` | `openssl rand -hex 32` output | Independent secret for HMAC-hashing client IPs; do not reuse the LiveKit secret |

3. Deploy, then smoke-test: create a room, join from a second device/network, check mic/camera/screen share, set a room password and join with it, and confirm response headers include CSP / `X-Frame-Options: DENY` / `Permissions-Policy` (sent by `next.config.mjs`).

## 5. Usage Monitoring

Host controls show session duration and an **estimated** consumption (elapsed × participants) with an advisory after 90 minutes. It is a local estimate, not a provider meter — check the LiveKit Cloud dashboard for actual participant-minutes against the 5,000/month free tier.

## 6. Data Cleanup & Retention

Rooms expire logically after 24 hours, but expiry alone does not free storage. Ensure expired rooms, participants (including session-secret and room-password hashes), media-queue items, and stale rate-limit buckets are **purged on a schedule** (for example a Supabase `pg_cron` job or an external scheduled task hitting a maintenance routine), and monitor database size against the 500 MB free tier. Verify the purge actually runs after enabling it — unbounded growth of credential-hash rows is both a cost and a privacy problem.
