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
/**
 * Hard ceiling for one store operation before we fail + retire the pool.
 * 12s, not 9s: a cold instance's first operation can legitimately spend
 * up to the 5s connect_timeout reaching the pooler, then run the
 * ensureSchema DDL, then the transaction itself — 9s false-fired on that
 * path (observed 2026-12-27). 12s still answers before the client's 15s
 * fetch timeout and is nowhere near the 300s platform limit; healthy
 * operations are milliseconds, so this only bounds genuine wedges.
 */
export const DB_OPERATION_TIMEOUT_MS = 12_000;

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
 * SET LOCAL timeouts for the current transaction, as SEPARATE statements
 * that must be executed one at a time (see applyTransactionTimeouts).
 *
 * Regression 2026-12-27 (commit 3cee376): these were sent as one
 * `SELECT set_config('statement_timeout', '7000', true),
 * set_config('lock_timeout', '4000', true)`. That is valid vanilla
 * Postgres, but room creation then failed 5/5 in production with
 * `syntax error at or near "lock_timeout"` — the Supabase transaction
 * pooler intercepts/replays session-parameter changes and rewrote the
 * combined form into an invalid combined SET. One single-parameter
 * SET LOCAL per statement is the canonical form poolers track correctly.
 * The settings live on the backend serving this transaction and vanish
 * at COMMIT/ROLLBACK. Never combine these into one statement string
 * (no comma form, no multi-statement string, no combined set_config).
 */
export const TRANSACTION_TIMEOUTS_SQL_STATEMENTS: readonly string[] = [
  `SET LOCAL statement_timeout = '${DB_STATEMENT_TIMEOUT_MS}'`,
  `SET LOCAL lock_timeout = '${DB_LOCK_TIMEOUT_MS}'`,
];

/** Apply the transaction timeouts sequentially, one statement at a time. */
export async function applyTransactionTimeouts(
  execute: (statement: string) => Promise<unknown>,
): Promise<void> {
  for (const statement of TRANSACTION_TIMEOUTS_SQL_STATEMENTS) {
    await execute(statement);
  }
}

export class DatabaseTimeoutError extends Error {
  readonly code = "DATABASE_TIMEOUT";
  constructor(message = "Database operation timed out") {
    super(message);
    this.name = "DatabaseTimeoutError";
  }
}

/**
 * True for retryable DB unavailability: Postgres statement/lock
 * cancellation, client connect timeouts, and a connection destroyed
 * because its pool was recycled. These map to 503, never a bare 500.
 */
export function isDatabaseTimeoutError(error: unknown): boolean {
  if (error instanceof DatabaseTimeoutError) return true;
  const code = (error as { code?: unknown } | null)?.code;
  // 57014 = query_canceled (statement_timeout / lock_timeout / cancel).
  if (
    code === "57014" ||
    code === "CONNECT_TIMEOUT" ||
    code === "ETIMEDOUT" ||
    code === "CONNECTION_DESTROYED"
  ) {
    return true;
  }
  const message = error instanceof Error ? error.message : "";
  return /statement timeout|canceling statement|lock timeout|connect timeout|connection timeout|connection destroyed/i.test(message);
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

/**
 * Deadline + SAFE pool recycle for one store instance.
 *
 * The first version disposed the pool the instant one operation timed
 * out. With `max: 1` on Vercel, concurrent requests share that pool, so
 * disposing it killed unrelated in-flight operations with
 * CONNECTION_DESTROYED (observed on media-queue GET, 2026-12-27).
 *
 * Safe semantics: on timeout the store is RETIRED immediately (the
 * caller clears the singleton, so future requests build a fresh pool),
 * but the old pool is only disposed once every operation that was in
 * flight on it has actually settled — a grace cap disposes it anyway
 * if a wedged underlying operation never settles, by which time every
 * caller has long since received its own deadline error, so nothing
 * waiting on a response can be hurt. In-flight is counted on the
 * underlying operation's settle, not the deadline race's.
 */
export const DB_RECYCLE_GRACE_MS = 60_000;

export class DeadlineRecycleGuard {
  private active = 0;
  private retired = false;
  private disposed = false;
  private graceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly dispose: () => void,
    private readonly graceMs: number = DB_RECYCLE_GRACE_MS,
  ) {}

  get isRetired(): boolean {
    return this.retired;
  }

  async run<T>(
    operation: () => Promise<T>,
    onRetire: () => void,
    timeoutMs: number = DB_OPERATION_TIMEOUT_MS,
  ): Promise<T> {
    this.active += 1;
    const tracked = (async () => operation())().finally(() => {
      this.active -= 1;
      this.maybeDispose();
    });
    return withDatabaseDeadline(() => tracked, timeoutMs, () => this.retire(onRetire));
  }

  private retire(onRetire: () => void): void {
    if (this.retired) return;
    this.retired = true;
    try {
      // Replace the singleton NOW so new requests get a fresh pool;
      // only the old pool's disposal is deferred.
      onRetire();
    } finally {
      this.graceTimer = setTimeout(() => this.forceDispose(), this.graceMs);
      (this.graceTimer as { unref?: () => void }).unref?.();
      this.maybeDispose();
    }
  }

  private maybeDispose(): void {
    if (this.retired && this.active === 0) this.forceDispose();
  }

  private forceDispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.graceTimer) clearTimeout(this.graceTimer);
    try {
      this.dispose();
    } catch {
      // Disposal must never surface as a request error.
    }
  }
}

const recycleGuards = new WeakMap<object, DeadlineRecycleGuard>();

/**
 * Run one store operation under the deadline, recycling that store's
 * pool safely (see DeadlineRecycleGuard) if it times out. `store` keys
 * the guard, so all operations on one store instance share in-flight
 * accounting; a replacement store gets a fresh guard.
 */
export function runStoreOperationWithDeadline<T>(
  store: object,
  dispose: () => void,
  onRetire: () => void,
  operation: () => Promise<T>,
  timeoutMs: number = DB_OPERATION_TIMEOUT_MS,
): Promise<T> {
  let guard = recycleGuards.get(store);
  if (!guard) {
    guard = new DeadlineRecycleGuard(dispose);
    recycleGuards.set(store, guard);
  }
  return guard.run(operation, onRetire, timeoutMs);
}
