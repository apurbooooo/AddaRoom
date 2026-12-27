# Mode B — Optional Free Cloud Deployment Guide

AddaRoom supports deployment using standard free cloud tiers. This mode is completely optional and meant for testing without dedicated VPS infrastructure. For the full step-by-step, see [PRODUCTION_DEPLOYMENT.md](PRODUCTION_DEPLOYMENT.md).

---

## Architecture Components

1. **Next.js web application**: hosted on **Vercel Hobby** (free)
2. **Database**: hosted on **Supabase Free** or **Neon PostgreSQL** (free)
3. **WebRTC media SFU**: hosted on **LiveKit Cloud Build** (free developer tier)

> [!IMPORTANT]
> **No WebRTC on Vercel**: Vercel does not host the WebRTC SFU media server. Browser WebRTC media flows directly between the participant's device and the LiveKit media server. The app's CSP allows signaling to the configured LiveKit host (`NEXT_PUBLIC_LIVEKIT_URL`) and YouTube embeds for the watch party.

---

## Free Tier Quotas & Provider Restrictions

| Provider | Free Quota | Considerations |
|----------|------------|----------------|
| **Vercel Hobby** | Free personal-use plan with usage limits | Non-commercial use only; quotas can change |
| **Supabase Free** | 500 MB database, 5 GB egress, up to 2 active projects | Projects may pause after a week of low activity |
| **LiveKit Cloud Build** | 5,000 WebRTC participant-minutes and 50 GB downstream transfer / month | Hard caps shared across free projects; new connections fail when quota is reached |

These quotas were checked against provider documentation on November 6, 2026. Review the official [Vercel Hobby](https://vercel.com/docs/plans/hobby), [Supabase pricing and pausing](https://supabase.com/pricing), and [LiveKit Cloud quotas](https://docs.livekit.io/deploy/admin/quotas-and-limits/) pages before relying on a free deployment. The in-app quota monitor is only an elapsed-time × participants estimate, not a provider meter.

---

## Step-by-Step Setup

### 1. Database Setup (Supabase / Neon)
1. Create a free project at [supabase.com](https://supabase.com).
2. Create the schema via **one** path only — `pnpm db:migrate` against a direct/session connection, **or** pasting `supabase/schema.sql` in the SQL Editor — not both.
3. Enable Row Level Security with no `anon`/`authenticated` policies (the app uses a direct Postgres connection, never the anon key/PostgREST), and schedule purging of expired room data. See [PRODUCTION_DEPLOYMENT.md](PRODUCTION_DEPLOYMENT.md) §2 and §6.
4. In Supabase **Connect**, choose the shared/transaction pooler URI for serverless use and set it as `DATABASE_URL`. The app uses one Postgres.js connection per warm Vercel instance and disables prepared statements for transaction-pooler compatibility.

### 2. LiveKit Cloud Setup
1. Create a free account at [cloud.livekit.io](https://cloud.livekit.io).
2. Create a new project.
3. Note your project credentials:
   - WebSocket URL (e.g., `wss://yourproject.livekit.cloud`)
   - API key
   - API secret

### 3. Deploy to Vercel
1. Push your repository to GitHub (upstream: `https://github.com/apurbooooo/AddaRoom.git`).
2. Import the project into Vercel.
3. Configure the following environment variables in Vercel (placeholders shown — use real values, never commit them):
   ```env
   DATABASE_URL=postgres://postgres.[YOUR_PROJECT_REF]:[YOUR_DB_PASSWORD]@aws-0-[REGION].pooler.supabase.com:6543/postgres?sslmode=require
   LIVEKIT_URL=https://yourproject.livekit.cloud
   NEXT_PUBLIC_LIVEKIT_URL=wss://yourproject.livekit.cloud
   LIVEKIT_API_KEY=[YOUR_LIVEKIT_API_KEY]
   LIVEKIT_API_SECRET=[YOUR_LIVEKIT_API_SECRET]
   RATE_LIMIT_SECRET=[GENERATED_32_BYTE_HEX_SECRET]
   ```
   Generate `RATE_LIMIT_SECRET` independently (`openssl rand -hex 32`); production refuses to start without these variables.
4. Deploy, then smoke-test with two devices and verify the security headers (CSP, frame denial, Permissions-Policy) are present.

If you put another proxy in front of Vercel, Vercel overwrites the standard forwarded IP header unless the Enterprise Trusted Proxy feature is enabled. The app's rate limit then sees Vercel's observed address; do not claim per-user IP throttling through an unsupported proxy chain. See [Vercel request headers](https://vercel.com/docs/headers/request-headers).
