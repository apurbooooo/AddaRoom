import { describe, expect, it } from "vitest";
import {
  isUsableKrispMicTrack,
  KRISP_STORAGE_KEY,
  krispToggleAction,
  noisePillAction,
  resolveKrispEnableTarget,
  krispProcessorOptions,
  loadKrispPreference,
  micNoiseSuppression,
  saveKrispPreference,
  shouldIdlePreloadKrisp,
  krispErrorDetail,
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

describe("krispToggleAction (failed state is escapable)", () => {
  it("turns OFF from every requested state, including failed", () => {
    for (const state of ["on", "pending", "loading", "failed"] as const) {
      expect(krispToggleAction(state, true)).toBe("disable");
    }
  });
  it("enables only from off with no saved request", () => {
    expect(krispToggleAction("off", false)).toBe("enable");
    expect(krispToggleAction("off", true)).toBe("disable");
  });
  it("unsupported only allows clearing a saved preference", () => {
    expect(krispToggleAction("unsupported", true)).toBe("disable");
    expect(krispToggleAction("unsupported", false)).toBe("none");
  });
});

describe("noisePillAction (pill never flips basic NR under a Krisp label)", () => {
  it("controls Krisp while requested/on/pending/loading/failed", () => {
    for (const state of ["on", "pending", "loading", "failed"] as const) {
      expect(noisePillAction(state, true)).toBe("krisp");
      expect(noisePillAction(state, false)).toBe("krisp");
    }
    expect(noisePillAction("off", true)).toBe("krisp");
  });
  it("controls basic NR only when Krisp is fully off", () => {
    expect(noisePillAction("off", false)).toBe("basic-noise");
    expect(noisePillAction("unsupported", false)).toBe("basic-noise");
  });
});

describe("isUsableKrispMicTrack / resolveKrispEnableTarget (muted enable -> pending)", () => {
  const liveTrack = () => ({
    getProcessor: () => null,
    setProcessor: async () => {},
    mediaStreamTrack: { readyState: "live", enabled: true, muted: false },
  });

  it("accepts a live, enabled, unmuted mic track", () => {
    expect(isUsableKrispMicTrack(liveTrack())).toBe(true);
  });
  it("rejects muted, disabled, ended, and absent tracks", () => {
    const muted = liveTrack(); muted.mediaStreamTrack.muted = true;
    const disabled = liveTrack(); disabled.mediaStreamTrack.enabled = false;
    const ended = liveTrack(); ended.mediaStreamTrack.readyState = "ended";
    for (const track of [muted, disabled, ended, null, undefined]) {
      expect(isUsableKrispMicTrack(track)).toBe(false);
      expect(resolveKrispEnableTarget(track, null)).toBeNull();
    }
  });
  it("rejects a DOM click event leaking in as the override track", () => {
    const clickEvent = { type: "click", target: {}, preventDefault: () => {} };
    expect(isUsableKrispMicTrack(clickEvent)).toBe(false);
    // Falls back to the room mic; with no mic (muted) resolves to null
    // so the caller goes pending instead of failing on attach.
    const roomMic = liveTrack();
    expect(resolveKrispEnableTarget<unknown>(clickEvent, roomMic)).toBe(roomMic);
    expect(resolveKrispEnableTarget(clickEvent, null)).toBeNull();
  });
  it("prefers a usable override, else the room mic", () => {
    const override = liveTrack();
    const roomMic = liveTrack();
    expect(resolveKrispEnableTarget(override, roomMic)).toBe(override);
    expect(resolveKrispEnableTarget(null, roomMic)).toBe(roomMic);
  });
});

describe("iOS Krisp path (defer construction to a gesture)", () => {
  it("never idle-preloads on iOS, even with a saved preference", () => {
    expect(shouldIdlePreloadKrisp({ supported: true, isIOS: true })).toBe(false);
    expect(shouldIdlePreloadKrisp({ supported: true, isIOS: true, preferenceOn: true })).toBe(false);
  });
  it("uses low quality and SDK-default buffering on iOS/Safari", () => {
    expect(krispProcessorOptions(8, { isIOS: true })).toEqual({ quality: "low" });
    expect(krispProcessorOptions(8, { isSafari: true })).toEqual({ quality: "low" });
    expect(krispProcessorOptions(8, { isIOS: false }).quality).toBe("high");
  });
  it("formats a short error detail for diagnosis", () => {
    const err = new Error("worklet failed"); err.name = "NotSupportedError";
    expect(krispErrorDetail(err)).toBe("NotSupportedError: worklet failed");
    expect(krispErrorDetail(new Error("boom"))).toBe("boom");
    expect(krispErrorDetail(null)).toBe("unknown error");
    expect(krispErrorDetail(new Error("x".repeat(300))).length).toBeLessThanOrEqual(160);
  });
});
