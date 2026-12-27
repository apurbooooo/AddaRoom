# AddaRoom TODO / Roadmap

Brand direction (current, in code): dark background with **neon cyan
`#27dfff` / violet `#a855f7`** accents. The old lime (`#BBFB2B`) redesign
brief that used to live here is retired — do not reintroduce it.

## Done

- [x] Landing, create/join flows, invite code + QR, pre-join preview with
      camera/microphone pickers.
- [x] Live room: voice/video, screen share, floating chat overlay over
      screen share, reactions, raise hand, host controls (title, lock,
      room password, mute, transfer, end).
- [x] Media queue / watch party (YouTube + direct HTTPS media) with
      server-authoritative playback state.
- [x] Krisp noise cancellation with loading/unsupported/failed states.
- [x] Illustrated avatar catalog (SVG), neon cyan/violet brand identity.
- [x] Single merged `next.config.mjs` with CSP + security headers
      (duplicate config removed; headers are actually sent now).
- [x] Working lint: ESLint 9 flat config (`eslint.config.mjs`),
      `pnpm lint` = `eslint .`; pnpm/Node versions pinned.
- [x] Self-host hardening: no default secrets in compose/LiveKit config,
      loopback-only Postgres, pinned images, healthchecks,
      `NEXT_PUBLIC_LIVEKIT_URL` derived from `DOMAIN_NAME`.
- [x] Docs refresh: quotas, token TTL (2h), room passwords, media queue,
      Krisp, security headers, honest test coverage.

## Next

- [ ] Two-user / two-device end-to-end verification (chat, reactions,
      host mute/transfer, lock + wrong-password join, capacity rejection)
      and a small Playwright E2E suite for create/join/leave.
- [ ] Live PostgreSQL integration tests for the production store
      (row-lock capacity, host leave/transfer, expiry) — today only the
      in-memory store is unit-tested.
- [ ] Data retention: verify expired rooms/participants/queue rows are
      purged on a schedule in production (see
      docs/PRODUCTION_DEPLOYMENT.md) and add a regression test.
- [ ] Align the in-app quota banner/dialog copy with the current
      5,000 participant-minute free tier (docs already updated).
- [ ] Burn down lint warnings (`any`, unused vars) and then tighten those
      rules from `warn` to `error` in `eslint.config.mjs`.
- [ ] Accessibility pass: dialog semantics/focus management, aria-labels,
      contrast, pinch-zoom.
- [ ] Dependency upgrades in their own PRs: Next.js 16, Tailwind CSS 4,
      Zod 4, Vitest 5 — each with build/test verification.
- [ ] Reduce room-view re-render rate (mic level / playback timers) and
      cap chat history rendering.

## Rules for contributors

- Never commit secrets or a filled-in `.env*` file.
- Keep the free-first constraint: no mandatory paid services.
- Update docs in the same PR as behavior changes.
