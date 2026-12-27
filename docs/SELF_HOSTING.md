# Self-Hosting AddaRoom (Docker Compose)

Run the full stack on your own remote VM (e.g. Oracle Cloud Always Free, Hetzner, DigitalOcean, Linode): Caddy for automatic HTTPS, the Next.js app, the LiveKit SFU, and PostgreSQL — all via Docker Compose.

> [!WARNING]
> Your personal PC is **not** a production server. This setup targets a remote VM with a public IP and a domain name pointing at it.

**There are no default secrets.** Compose fails fast with a clear error if a required secret is missing, Postgres is bound to loopback only, images are pinned, and LiveKit keys come from your `.env` — never from a committed config file.

---

## 1. Prerequisites & Firewall

- A domain (e.g. `adda.example.com`) with a DNS `A`/`AAAA` record pointing at the VM.
- Docker Engine + Compose plugin on the VM.
- Open these ports in the provider firewall/security list:

| Port / Protocol | Service | Description |
|-----------------|---------|-------------|
| `80 / TCP` | Caddy | HTTP (ACME challenge & HTTPS redirect) |
| `443 / TCP+UDP` | Caddy | HTTPS / HTTP-3 for the web app and `wss://<domain>/livekit` signaling |
| `7881 / TCP` | LiveKit | WebRTC TCP fallback |
| `50000-50050 / UDP` | LiveKit | WebRTC UDP media traffic |
| `3478 / UDP`, `5349 / TCP` | LiveKit TURN | **Only if you enable TURN** (see §5) |

Do **not** open 3000, 5432, or 7880 publicly: the app, Postgres, and LiveKit signaling are loopback-bound and reached through Caddy / the compose network.

---

## 2. Clone

```bash
git clone https://github.com/apurbooooo/AddaRoom.git /opt/addaroom
cd /opt/addaroom
```

## 3. Create `.env` with real, generated secrets

```bash
cp .env.example .env
# Generate each secret separately:
openssl rand -hex 32   # POSTGRES_PASSWORD (URL-safe hex)
openssl rand -hex 32   # LIVEKIT_API_SECRET
openssl rand -hex 32   # RATE_LIMIT_SECRET
```

Then edit `.env` so the self-hosting section contains real values:

```env
DOMAIN_NAME=adda.example.com
ACME_EMAIL=admin@example.com
POSTGRES_USER=addaroom
POSTGRES_DB=addaroom
POSTGRES_PASSWORD=<generated hex secret>
LIVEKIT_API_KEY=<choose a key id, e.g. addaroom-prod>
LIVEKIT_API_SECRET=<generated hex secret>
RATE_LIMIT_SECRET=<generated hex secret>
```

Notes:

- Keep `.env` out of git (it is gitignored) and readable only by the operator (`chmod 600 .env`).
- You do **not** set `DATABASE_URL` or `NEXT_PUBLIC_LIVEKIT_URL` for the compose stack: compose derives `DATABASE_URL` from the `POSTGRES_*` values and derives the browser LiveKit URL as **`wss://<DOMAIN_NAME>/livekit`** (Caddy proxies `/livekit` to the SFU). That build-time URL is what remote browsers dial — it must never be `ws://localhost:7880` in production.
- Do not edit keys into `livekit.yaml`; compose injects them via `LIVEKIT_KEYS` from `.env`. `livekit.yaml` already sets `rtc.use_external_ip: true`, which is required behind NAT so ICE candidates advertise the VM's public IP.

## 4. Launch

```bash
docker compose --profile prod up -d --build
docker compose ps          # wait for app/livekit/postgres/caddy = healthy
docker compose logs -f app # migrations run on app start, then the server
```

The app will be live at `https://adda.example.com`. Create a room and join it from a second device/network to verify media (UDP 50000–50050) actually flows.

Local-only testing without a domain: `docker compose up -d --build` starts app/Postgres/LiveKit on loopback; set `NEXT_PUBLIC_LIVEKIT_URL=ws://localhost:7880` in `.env` for that case only, and open `http://127.0.0.1:3000`. Camera/microphone require a secure context, so real calls need the HTTPS (prod profile) setup.

## 5. TURN (only with a domain + certificates)

TURN relays media for clients behind restrictive NAT/firewalls. It is **disabled by default** because TURN/TLS cannot work without a domain and certificates.

To enable it:

1. Point a hostname (e.g. `turn.adda.example.com`) at the VM and open `3478/udp` + `5349/tcp`.
2. Obtain a TLS certificate for that hostname (e.g. via Caddy/ACME or certbot) and mount the cert/key into the LiveKit container (add a volume in `docker-compose.yml`, e.g. `./certs:/etc/livekit-certs:ro`).
3. In `livekit.yaml`, replace the disabled `turn:` block with the commented example, setting your `domain`, `cert_file`, and `key_file`.
4. Uncomment the `3478:3478/udp` and `5349:5349/tcp` port mappings for the `livekit` service in `docker-compose.yml`.
5. `docker compose --profile prod up -d` and test from a restrictive network.

## 6. Operations

- **Updates**: `git pull && docker compose --profile prod up -d --build`. Image tags are pinned in `docker-compose.yml`/`Dockerfile`; bump them deliberately and re-test.
- **Backups**: back up the `postgres_data` volume (and `.env` separately, securely). Room data is short-lived, but losing the DB ends active rooms.
- **Cleanup**: rooms expire after 24 hours logically; make sure expired room/participant/queue rows are purged on a schedule so the database does not grow unbounded (see PRODUCTION_DEPLOYMENT.md).
- **Headers/TLS**: the app sends CSP/security headers itself; Caddy only terminates TLS and proxies. HSTS is sent by the app without `preload`.
