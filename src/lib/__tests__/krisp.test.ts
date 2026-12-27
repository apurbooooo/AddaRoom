import { describe, expect, it } from "vitest";
import {
  KRISP_STORAGE_KEY,
  krispProcessorOptions,
  loadKrispPreference,
  micNoiseSuppression,
  saveKrispPreference,
  shouldIdlePreloadKrisp,
} from "@/lib/krisp";

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    map,
  };
}

describe("Krisp preference persistence", () => {
  it("defaults off for first-time users", () => {
    expect(loadKrispPreference(fakeStorage())).toBe(false);
    expect(loadKrispPreference(null)).toBe(false);
  });
  it("round-trips the saved preference", () => {
    const storage = fakeStorage();
    saveKrispPreference(true, storage);
    expect(storage.map.get(KRISP_STORAGE_KEY)).toBe("true");
    expect(loadKrispPreference(storage)).toBe(true);
    saveKrispPreference(false, storage);
    expect(loadKrispPreference(storage)).toBe(false);
  });
  it("survives storage throwing (private mode)", () => {
    const broken = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
    };
    expect(loadKrispPreference(broken)).toBe(false);
    expect(() => saveKrispPreference(true, broken)).not.toThrow();
  });
});

describe("shouldIdlePreloadKrisp", () => {
  it("preloads on a normal connection", () => {
    expect(shouldIdlePreloadKrisp({ supported: true, effectiveType: "4g" })).toBe(true);
    expect(shouldIdlePreloadKrisp({ supported: true })).toBe(true);
  });
  it("never preloads when unsupported", () => {
    expect(shouldIdlePreloadKrisp({ supported: false, preferenceOn: true })).toBe(false);
  });
  it("skips idle preload on Save-Data / slow connections", () => {
    expect(shouldIdlePreloadKrisp({ supported: true, saveData: true })).toBe(false);
    for (const effectiveType of ["slow-2g", "2g", "3g"]) {
      expect(shouldIdlePreloadKrisp({ supported: true, effectiveType })).toBe(false);
    }
  });
  it("saved preference overrides the connection gate", () => {
    expect(shouldIdlePreloadKrisp({ supported: true, saveData: true, preferenceOn: true })).toBe(true);
  });
});

describe("krispProcessorOptions (low latency, quality by device)", () => {
  it("uses high quality + tight buffers on capable machines", () => {
    expect(krispProcessorOptions(8)).toEqual({ quality: "high", bufferOverflowMs: 50, bufferDropMs: 250 });
    expect(krispProcessorOptions(16).quality).toBe("high");
  });
  it("scales quality down on weak devices, buffers stay tight", () => {
    expect(krispProcessorOptions(4).quality).toBe("medium");
    expect(krispProcessorOptions(2).quality).toBe("low");
    expect(krispProcessorOptions(undefined).quality).toBe("medium");
    for (const cores of [2, 4, 8]) {
      const opts = krispProcessorOptions(cores);
      expect(opts.bufferOverflowMs).toBe(50); // SDK floor; default is 200
      expect(opts.bufferDropMs).toBeLessThan(500); // SDK default flush threshold
    }
  });
});

describe("micNoiseSuppression (no double processing)", () => {
  it("browser NS only when Krisp is not requested", () => {
    expect(micNoiseSuppression(true, false)).toBe(true);
    expect(micNoiseSuppression(true, true)).toBe(false);
    expect(micNoiseSuppression(false, false)).toBe(false);
    expect(micNoiseSuppression(false, true)).toBe(false);
  });
});
