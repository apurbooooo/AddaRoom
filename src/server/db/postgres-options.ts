import { postgresSslOption } from "./postgres-url";

/**
 * Bounded waits for every Postgres client.
 *
 * Incident 2026-12-27: a transient pooler/DB stall left requests hanging
 * until the platform's 300s function timeout (154 timeouts), because the
 * clients had no connect timeout and queries had no statement bound, and
 * with `max: 1` on Vercel one wedged connection blocked every later query
 * on that instance.
 *
 * Bounds, in seconds (normal queries here are milliseconds):
 * - connect_timeout 5s: a dead/stale socket fails fast instead of hanging.
 * - idle_timeout 20s / max_lifetime 300s / keep_alive 30s: connections are
 *   recycled so a half-dead pooled socket is not reused forever.
 * - Per-statement bounds are applied with SET LOCAL *inside* transactions
 *   (see applyTransactionTimeouts): statement_timeout/lock_timeout sent as
 *   startup parameters are ignored or refused by transaction-mode poolers
 *   (Supabase PgBouncer/Supavisor), so they cannot be relied on there.
 * - Non-transactional statements are bounded by an application deadline
 *   (withDatabaseDeadline) that also recycles the store/pool, so a wedged
 *   max:1 connection can never poison the singleton.
 */
export const DB_CONNECT_TIMEOUT_SECONDS = 5;
export const DB_STATEMENT_TIMEOUT_MS = 7_000;
export const DB_LOCK_TIMEOUT_MS = 4_000;
/** Hard ceiling for one store operation before we fail + recycle the pool. */
export const DB_OPERATION_TIMEOUT_MS = 9_000;

export function postgresClientOptions(databaseUrl: string, max: number) {
  return {
    max,
    connect_timeout: DB_CONNECT_TIMEOUT_SECONDS,
    idle_timeout: 20,
    max_lifetime: 300,
    keep_alive: 30,
    prepare: false, // Required for Supabase PgBouncer / transaction pooler on port 6543
    ssl: postgresSslOption(databaseUrl),
  };
}

/**
 * SET LOCAL timeouts for the current transaction. Safe behind a
 * transaction-mode pooler: the settings live on the backend serving this
 * transaction and vanish at COMMIT/ROLLBACK.
 */
export const TRANSACTION_TIMEOUTS_SQL =
  `SELECT set_config('statement_timeout', '${DB_STATEMENT_TIMEOUT_MS}', true), ` +
  `set_config('lock_timeout', '${DB_LOCK_TIMEOUT_MS}', true)`;

export class DatabaseTimeoutError extends Error {
  readonly code = "DATABASE_TIMEOUT";
  constructor(message = "Database operation timed out") {
    super(message);
    this.name = "DatabaseTimeoutError";
  }
}

/** True for Postgres statement/lock cancellation and client connect timeouts. */
export function isDatabaseTimeoutError(error: unknown): boolean {
  if (error instanceof DatabaseTimeoutError) return true;
  const code = (error as { code?: unknown } | null)?.code;
  // 57014 = query_canceled (statement_timeout / lock_timeout / cancel).
  if (code === "57014" || code === "CONNECT_TIMEOUT" || code === "ETIMEDOUT") return true;
  const message = error instanceof Error ? error.message : "";
  return /statement timeout|canceling statement|lock timeout|connect timeout|connection timeout/i.test(message);
}

/**
 * Race an operation against a deadline. On timeout, `onTimeout` runs (pool
 * recycle) and a DatabaseTimeoutError is thrown so the API can answer 503
 * in seconds instead of hanging to the platform limit. The underlying
 * operation's late settle is observed by the race, so it cannot surface as
 * an unhandled rejection.
 */
export async function withDatabaseDeadline<T>(
  operation: () => Promise<T>,
  timeoutMs: number = DB_OPERATION_TIMEOUT_MS,
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          try {
            onTimeout?.();
          } catch {
            // Recycling must never mask the timeout itself.
          }
          reject(new DatabaseTimeoutError(`Database operation exceeded ${timeoutMs}ms`));
        }, timeoutMs);
        // Never keep a serverless instance alive just for this timer.
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
