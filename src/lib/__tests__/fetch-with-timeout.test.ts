import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWithTimeout, FetchTimeoutError, pollDelayMs } from "@/lib/fetch-with-timeout";

describe("fetchWithTimeout", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("aborts a hung request and throws FetchTimeoutError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((_input: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
      ),
    );
    await expect(fetchWithTimeout("/api/rooms", { method: "POST" }, 20)).rejects.toBeInstanceOf(
      FetchTimeoutError,
    );
  });

  it("passes through a fast response untouched", async () => {
    const response = new Response("{}", { status: 200 });
    vi.stubGlobal("fetch", vi.fn(async () => response));
    await expect(fetchWithTimeout("/api/rooms", {}, 1_000)).resolves.toBe(response);
  });

  it("does not disguise ordinary network errors as timeouts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    await expect(fetchWithTimeout("/api/rooms", {}, 1_000)).rejects.toBeInstanceOf(TypeError);
  });
});

describe("pollDelayMs", () => {
  it("keeps the base cadence while healthy and backs off on failures", () => {
    expect(pollDelayMs(0)).toBe(4_000);
    expect(pollDelayMs(1)).toBe(8_000);
    expect(pollDelayMs(2)).toBe(16_000);
    expect(pollDelayMs(3)).toBe(30_000);
    expect(pollDelayMs(10)).toBe(30_000);
  });
});
