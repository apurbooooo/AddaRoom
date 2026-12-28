# Multi-stage Dockerfile for AddaRoom Next.js application
# Node is pinned; pnpm is pinned via "packageManager" in package.json and
# provided by corepack, so local, CI and Docker builds use the same pnpm.
FROM node:22.14.0-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

# 1. Install dependencies only when needed
FROM base AS deps
WORKDIR /app
# pnpm-workspace.yaml carries install settings (e.g. allowed build scripts);
# it must be present or Docker installs diverge from local installs.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# 2. Build the application
FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# NEXT_PUBLIC_* values are inlined at build time. docker-compose.yml derives
# this from DOMAIN_NAME (wss://<domain>/livekit); pass it explicitly for
# manual builds. The localhost default is only for local smoke tests.
ARG NEXT_PUBLIC_LIVEKIT_URL=ws://localhost:7880
ENV NEXT_PUBLIC_LIVEKIT_URL=$NEXT_PUBLIC_LIVEKIT_URL
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production
ENV BUILD_STANDALONE=true
RUN pnpm build
# Stage the drizzle migrator entry points for the runner: Next's standalone
# tracing only includes modules the app routes import, and nothing imports
# drizzle-orm/postgres-js/migrator, so `node migrate.ts` in the runner would
# fail to resolve it. These two files are its whole extra dependency chain
# (migrator.js imports only node:crypto/node:fs; the driver is traced).
RUN mkdir -p /app/migrate-deps/drizzle-orm/postgres-js \
  && cp -L node_modules/drizzle-orm/postgres-js/migrator.js /app/migrate-deps/drizzle-orm/postgres-js/ \
  && cp -L node_modules/drizzle-orm/migrator.js /app/migrate-deps/drizzle-orm/

# 3. Production runner (non-root)
FROM node:22.14.0-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/drizzle ./drizzle
# Migration script + its only local import (postgres-url.ts). Copying just
# migrate.ts left the import unresolved and the self-host stack never
# started. Overlay the staged migrator files into standalone node_modules.
COPY --from=builder --chown=nextjs:nodejs /app/src/server/db/migrate.ts ./src/server/db/migrate.ts
COPY --from=builder --chown=nextjs:nodejs /app/src/server/db/postgres-url.ts ./src/server/db/postgres-url.ts
COPY --from=builder --chown=nextjs:nodejs /app/migrate-deps/ ./node_modules/

USER nextjs

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/ || exit 1

CMD ["node", "server.js"]
