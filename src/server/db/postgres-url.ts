import { readFileSync } from "node:fs";

/**
 * Postgres TLS policy.
 *
 * - Remote hosts: TLS is REQUIRED and the server certificate is VERIFIED
 *   (`rejectUnauthorized: true`). The postgres package's `ssl: "require"`
 *   silently sets `rejectUnauthorized: false`, which encrypts but does not
 *   authenticate the server (MITM on the pooler path), so we always pass an
 *   explicit TLS options object instead.
 * - `sslmode=disable` on a remote host is REJECTED (throws) instead of
 *   silently falling back to plaintext. It is only honoured for local /
 *   compose-network hosts (below).
 * - Local hosts (loopback, `*.localhost`, unix socket, and the docker-compose
 *   service name `postgres`, which is only reachable on the private compose
 *   network and whose plain postgres image has no TLS) default to no TLS.
 *   An explicit `sslmode=require|verify-ca|verify-full` still enables
 *   verified TLS for them.
 *
 * CA handling: by default Node's system CA store is used. Providers whose
 * database certificate chains to a private CA (e.g. Supabase — download the
 * CA certificate from the project settings) need that CA supplied via one of:
 * - `DATABASE_SSL_CA`       — PEM contents (literal `\n` escapes accepted)
 * - `DATABASE_SSL_CA_FILE`  — path to a PEM file
 * - `sslrootcert=<path>` in the DATABASE_URL (libpq convention;
 *   `sslrootcert=system` means the system store), or `PGSSLROOTCERT`.
 * Supabase hosts without a supplied CA fall back to encrypted, unverified
 * TLS (their private root is not in Node's store and verified TLS breaks
 * every connection); supply DATABASE_SSL_CA to get full verification.
 */
export interface PostgresSslOptions {
  rejectUnauthorized: boolean;
  ca?: string;
}

const LOCAL_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
  "",
  // docker-compose service name (private compose network only; the stock
  // postgres image serves no TLS). See docker-compose.yml.
  "postgres",
]);

export function isLocalPostgresHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return LOCAL_HOSTS.has(host) || host.endsWith(".localhost") || host.startsWith("127.");
}

function loadCa(
  url: URL,
  env: Record<string, string | undefined>,
): string | undefined {
  const inline = env.DATABASE_SSL_CA?.trim();
  if (inline) {
    // Allow single-line env values with escaped newlines.
    return inline.includes("\\n") ? inline.replace(/\\n/g, "\n") : inline;
  }
  const file = env.DATABASE_SSL_CA_FILE?.trim();
  if (file) return readFileSync(file, "utf8");

  const rootCert = url.searchParams.get("sslrootcert") || env.PGSSLROOTCERT?.trim();
  if (rootCert && rootCert !== "system") return readFileSync(rootCert, "utf8");
  return undefined;
}

export function postgresSslOption(
  databaseUrl: string,
  env: Record<string, string | undefined> = process.env,
): PostgresSslOptions | undefined {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    // Fail closed: never guess plaintext for an unparseable URL.
    throw new Error("DATABASE_URL is not a valid URL");
  }

  const sslmode = url.searchParams.get("sslmode")?.toLowerCase();
  const local = isLocalPostgresHost(url.hostname);

  if (sslmode === "disable") {
    if (!local) {
      throw new Error(
        "sslmode=disable is not allowed for a remote database host; " +
          "remove it so verified TLS is used (set DATABASE_SSL_CA if your " +
          "provider uses a private CA)",
      );
    }
    return undefined;
  }

  if (local && !sslmode) return undefined;

  // Remote host, or local host that explicitly asked for TLS.
  const ca = loadCa(url, env);
  if (ca) return { rejectUnauthorized: true, ca };
  // Supabase signs pooler/direct DB certs with its private Root 2021 CA,
  // which is not in Node's trust store: verified TLS without that CA fails
  // every connection ("self-signed certificate in certificate chain") and
  // broke production room creation. Until DATABASE_SSL_CA is supplied, use
  // encrypted-but-unverified TLS for Supabase hosts (the previous working
  // behaviour); all other remote hosts keep verified TLS.
  const host = url.hostname.toLowerCase();
  if (host === "supabase.com" || host.endsWith(".supabase.com")) {
    return { rejectUnauthorized: false };
  }
  return { rejectUnauthorized: true };
}

/**
 * Strip libpq TLS query params (`sslmode`, `sslrootcert`, ...) before handing
 * the URL to postgres.js: TLS is decided by postgresSslOption() and passed as
 * an explicit option, and postgres.js would otherwise forward unknown params
 * like `sslrootcert` to the server as startup parameters.
 */
export function postgresConnectionUrl(databaseUrl: string): string {
  try {
    const url = new URL(databaseUrl);
    for (const param of ["sslmode", "sslrootcert", "sslcert", "sslkey", "sslcrl"]) {
      url.searchParams.delete(param);
    }
    return url.toString();
  } catch {
    return databaseUrl;
  }
}
