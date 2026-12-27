import { describe, expect, it, vi } from "vitest";
import {
  applyTransactionTimeouts,
  DatabaseTimeoutError,
  DB_OPERATION_TIMEOUT_MS,
  DeadlineRecycleGuard,
  isDatabaseTimeoutError,
  postgresClientOptions,
  TRANSACTION_TIMEOUTS_SQL_STATEMENTS,
  withDatabaseDeadline,
} from "@/server/db/postgres-options";
import { internalError } from "@/server/api-helpers";

describe("postgresClientOptions", () => {
  it("bounds connect/idle/lifetime waits and disables prepared statements", () => {
    const options = postgresClientOptions("postgres://u:p@host:6543/db", 1);
    expect(options.max).toBe(1);
    expect(options.connect_timeout).toBeGreaterThan(0);
    expect(options.connect_timeout).toBeLessThanOrEqual(10);
    expect(options.idle_timeout).toBeGreaterThan(0);
    expect(options.max_lifetime).toBeGreaterThan(0);
    expect(options.prepare).toBe(false);
  });
});

describe("transaction timeout SQL (2026-12-27 pooler regression)", () => {
  it("is exactly two separate single-parameter SET LOCAL statements", () => {
    // Regression: one combined SELECT set_config(...), set_config(...)
    // made production room creation fail 5/5 with
    // `syntax error at or near "lock_timeout"` behind the Supabase
    // transaction pooler. Pin the exact wire strings so any recombining
    // (comma form, multi-statement string, combined set_config) fails CI.
    expect(TRANSACTION_TIMEOUTS_SQL_STATEMENTS).toEqual([
      "SET LOCAL statement_timeout = '7000'",
      "SET LOCAL lock_timeout = '4000'",
    ]);
    for (const statement of TRANSACTION_TIMEOUTS_SQL_STATEMENTS) {
      expect(statement).toMatch(/^SET LOCAL (statement_timeout|lock_timeout) = '\d+'$/);
      expect(statement).not.toContain(",");
      expect(statement).not.toContain(";");
      expect(statement).not.toContain("set_config");
    }
  });

  it("executes the statements sequentially, one at a time, in order", async () => {
    const calls: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const execute = vi.fn((statement: string) => {
      calls.push(statement);
      if (calls.length === 1) {
        return new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return Promise.resolve();
    });
    const applying = applyTransactionTimeouts(execute);
    // Second statement must not be sent until the first completes.
    await Promise.resolve();
    expect(calls).toEqual(["SET LOCAL statement_timeout = '7000'"]);
    releaseFirst?.();
    await applying;
    expect(calls).toEqual([
      "SET LOCAL statement_timeout = '7000'",
      "SET LOCAL lock_timeout = '4000'",
    ]);
  });

  it("keeps the operation deadline inside the client's 15s timeout", () => {
    expect(DB_OPERATION_TIMEOUT_MS).toBe(12_000);
    expect(DB_OPERATION_TIMEOUT_MS).toBeLessThan(15_000);
  });
});

describe("DeadlineRecycleGuard (safe pool recycle)", () => {
  it("retires immediately on timeout but disposes only after in-flight ops settle", async () => {
    const dispose = vi.fn();
    const onRetire = vi.fn();
    const guard = new DeadlineRecycleGuard(dispose, 60_000);
    let releaseWedged: (() => void) | undefined;
    let releaseConcurrent: (() => void) | undefined;

    const wedged = guard.run(
      () => new Promise<string>((resolve) => { releaseWedged = () => resolve("wedged"); }),
      onRetire,
      20,
    );
    const concurrent = guard.run(
      () => new Promise<string>((resolve) => { releaseConcurrent = () => resolve("ok"); }),
      onRetire,
      5_000,
    );

    await expect(wedged).rejects.toBeInstanceOf(DatabaseTimeoutError);
    // Singleton replacement happens now; the shared pool is NOT disposed
    // while the concurrent operation is still in flight on it.
    expect(onRetire).toHaveBeenCalledTimes(1);
    expect(dispose).not.toHaveBeenCalled();

    releaseConcurrent?.();
    await expect(concurrent).resolves.toBe("ok");
    // Wedged underlying operation still has not settled: still no dispose.
    expect(dispose).not.toHaveBeenCalled();

    releaseWedged?.();
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  });

  it("disposes after the grace cap if a wedged operation never settles", async () => {
    const dispose = vi.fn();
    const guard = new DeadlineRecycleGuard(dispose, 40);
    await expect(
      guard.run(() => new Promise(() => {}), vi.fn(), 10),
    ).rejects.toBeInstanceOf(DatabaseTimeoutError);
    expect(dispose).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  });
});

describe("isDatabaseTimeoutError", () => {
  it("recognizes statement cancellation and connect timeouts", () => {
    expect(isDatabaseTimeoutError(new DatabaseTimeoutError())).toBe(true);
    expect(isDatabaseTimeoutError(Object.assign(new Error("canceling statement"), { code: "57014" }))).toBe(true);
    expect(isDatabaseTimeoutError(Object.assign(new Error("x"), { code: "CONNECT_TIMEOUT" }))).toBe(true);
    expect(isDatabaseTimeoutError(new Error("statement timeout"))).toBe(true);
    // Pool recycled under an operation: retryable 503, not a 500.
    expect(
      isDatabaseTimeoutError(
        Object.assign(new Error("write CONNECTION_DESTROYED pooler.supabase.com:6543"), {
          code: "CONNECTION_DESTROYED",
        }),
      ),
    ).toBe(true);
  });

  it("does not swallow unrelated errors", () => {
    expect(isDatabaseTimeoutError(new Error("unique violation"))).toBe(false);
    expect(isDatabaseTimeoutError(Object.assign(new Error("x"), { code: "23505" }))).toBe(false);
    expect(isDatabaseTimeoutError(null)).toBe(false);
  });
});

describe("withDatabaseDeadline", () => {
  it("returns fast results unchanged", async () => {
    await expect(withDatabaseDeadline(async () => 42, 1_000)).resolves.toBe(42);
  });

  it("times out a wedged operation and runs the recycle hook once", async () => {
    const onTimeout = vi.fn();
    await expect(
      withDatabaseDeadline(() => new Promise(() => {}), 20, onTimeout),
    ).rejects.toBeInstanceOf(DatabaseTimeoutError);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it("propagates ordinary operation errors", async () => {
    await expect(
      withDatabaseDeadline(async () => {
        throw new Error("boom");
      }, 1_000),
    ).rejects.toThrow("boom");
  });
});

describe("internalError DB-timeout mapping", () => {
  it("answers a retryable 503 with a human message, not a 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = internalError("/api/rooms", new DatabaseTimeoutError());
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("5");
    const body = await response.json();
    expect(body.code).toBe("DATABASE_TIMEOUT");
    expect(body.message).toMatch(/try again/i);
    vi.restoreAllMocks();
  });

  it("keeps generic errors as 500", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(internalError("/api/rooms", new Error("boom")).status).toBe(500);
    vi.restoreAllMocks();
  });
});
