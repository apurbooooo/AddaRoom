import { describe, expect, it, vi } from "vitest";
import {
  DatabaseTimeoutError,
  isDatabaseTimeoutError,
  postgresClientOptions,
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

describe("isDatabaseTimeoutError", () => {
  it("recognizes statement cancellation and connect timeouts", () => {
    expect(isDatabaseTimeoutError(new DatabaseTimeoutError())).toBe(true);
    expect(isDatabaseTimeoutError(Object.assign(new Error("canceling statement"), { code: "57014" }))).toBe(true);
    expect(isDatabaseTimeoutError(Object.assign(new Error("x"), { code: "CONNECT_TIMEOUT" }))).toBe(true);
    expect(isDatabaseTimeoutError(new Error("statement timeout"))).toBe(true);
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
