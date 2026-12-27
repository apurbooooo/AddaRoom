/**
 * Postgres TLS policy: require TLS for any non-localhost host unless the
 * URL explicitly says sslmode=disable. (Previously TLS was opt-in via a
 * "supabase"/"sslmode=require" substring check, so a remote non-Supabase
 * database without sslmode silently used plaintext.)
 */
export function postgresSslOption(databaseUrl: string): "require" | undefined {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    return "require";
  }
  if (url.searchParams.get("sslmode") === "disable") return undefined;
  const host = url.hostname.toLowerCase();
  const isLocal =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".localhost") ||
    host === ""; // unix socket
  return isLocal ? undefined : "require";
}
