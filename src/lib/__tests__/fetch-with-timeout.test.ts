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

import { fetchWithRetry } from "@/lib/fetch-with-timeout";

describe("fetchWithRetry", () => {
  afterEach(() => vi.unstubAllGlobals());
  const noSleep = async () => {};

  it("retries 503s and returns the eventual success", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 503 }))
      .mockResolvedValueOnce(new Response("{}", { status: 504 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const onRetry = vi.fn();
    const res = await fetchWithRetry("/api/rooms/x/join", { method: "POST" }, { sleep: noSleep, onRetry });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it("does not retry non-retryable statuses", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await fetchWithRetry("/api/rooms/x/join", {}, { sleep: noSleep });
    expect(res.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries network errors, then rethrows after attempts run out", async () => {
    const fetchMock = vi.fn(async () => { throw new TypeError("fetch failed"); });
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchWithRetry("/api/rooms", {}, { sleep: noSleep })).rejects.toBeInstanceOf(TypeError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
