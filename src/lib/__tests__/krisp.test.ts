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
  micCaptureProcessing,
  saveKrispPreference,
  shouldIdlePreloadKrisp,
  krispErrorDetail,
  krispAttachDecision,
  isKrispAlreadyInitializedError,
  createSerialQueue,
  effectiveKrispRequested,
  resumeReachableAudioContexts,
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
  it("defaults ON for first-time users; explicit off is respected", () => {
    expect(loadKrispPreference(fakeStorage())).toBe(true);
    expect(loadKrispPreference(null)).toBe(true);
    expect(loadKrispPreference(fakeStorage({ [KRISP_STORAGE_KEY]: "false" }))).toBe(false);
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
    expect(loadKrispPreference(broken)).toBe(true);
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
    expect(krispProcessorOptions(8)).toEqual({ quality: "high", bufferOverflowMs: 100, bufferDropMs: 300 });
    expect(krispProcessorOptions(16).quality).toBe("high");
  });
  it("scales quality down on weak devices, buffers stay tight", () => {
    expect(krispProcessorOptions(4).quality).toBe("high"); // any normal desktop
    expect(krispProcessorOptions(2).quality).toBe("low");
    expect(krispProcessorOptions(undefined).quality).toBe("high");
    for (const cores of [2, 4, 8]) {
      const opts = krispProcessorOptions(cores);
      expect(opts.bufferOverflowMs).toBe(100); // stable, still low-latency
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

describe("micCaptureProcessing (no noise pumping)", () => {
  it("Krisp on: browser NS off, AGC off, EC + voice isolation on", () => {
    expect(micCaptureProcessing(true, true)).toEqual({
      noiseSuppression: false, echoCancellation: { exact: true },
      autoGainControl: false, voiceIsolation: true,
    });
  });
  it("browser NS only: NS on, AGC still off", () => {
    expect(micCaptureProcessing(true, false)).toEqual({
      noiseSuppression: true, echoCancellation: { exact: true },
      autoGainControl: false, voiceIsolation: true,
    });
  });
  it("all cancellation off: AGC back on for level", () => {
    expect(micCaptureProcessing(false, false)).toEqual({
      noiseSuppression: false, echoCancellation: { exact: true },
      autoGainControl: true, voiceIsolation: false,
    });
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

describe("Krisp processor lifecycle (init exactly once, destroy is terminal)", () => {
  it("re-enables in place when still attached to the target track (toggle/mute cycles)", () => {
    expect(krispAttachDecision({ attachedToTarget: true, processorInitialized: true }))
      .toBe("enable-existing");
    expect(krispAttachDecision({ attachedToTarget: true, processorInitialized: false }))
      .toBe("enable-existing");
  });
  it("attaches a never-initialized processor (first enable after preload)", () => {
    expect(krispAttachDecision({ attachedToTarget: false, processorInitialized: false }))
      .toBe("attach");
  });
  it("demands a fresh processor when initialized but not attached (device switch/rejoin/partial init)", () => {
    // Re-initializing this instance would throw SDK_ALREADY_INITIALIZED,
    // and if LiveKit destroyed it on unpublish it can never re-enable.
    expect(krispAttachDecision({ attachedToTarget: false, processorInitialized: true }))
      .toBe("fresh-processor");
  });
  it("classifies SDK_ALREADY_INITIALIZED as already-running, not a failure", () => {
    expect(isKrispAlreadyInitializedError(new Error("SDK_ALREADY_INITIALIZED"))).toBe(true);
    expect(isKrispAlreadyInitializedError(new Error("NetworkError when attempting to fetch resource."))).toBe(false);
    expect(isKrispAlreadyInitializedError(null)).toBe(false);
    expect(isKrispAlreadyInitializedError(undefined)).toBe(false);
  });
  it("serializes concurrent lifecycle operations in call order", async () => {
    const queue = createSerialQueue();
    const order: string[] = [];
    const slow = queue.run(async () => {
      await new Promise((r) => setTimeout(r, 20));
      order.push("enable");
      return "enabled";
    });
    const fast = queue.run(async () => {
      order.push("reapply");
      return "reapplied";
    });
    await expect(slow).resolves.toBe("enabled");
    await expect(fast).resolves.toBe("reapplied");
    expect(order).toEqual(["enable", "reapply"]);
  });
  it("a failed operation does not break the queue (retry after partial init still runs)", async () => {
    const queue = createSerialQueue();
    await expect(queue.run(async () => { throw new Error("SDK_ALREADY_INITIALIZED"); }))
      .rejects.toThrow("SDK_ALREADY_INITIALIZED");
    await expect(queue.run(async () => "fresh-retry")).resolves.toBe("fresh-retry");
  });
  it("init runs exactly once across racing enable + reapply", async () => {
    // Simulates the hook: both callers check attachment before either
    // init completes; serialization means the second sees the first's
    // attachment and re-enables instead of re-initializing.
    const queue = createSerialQueue();
    let attached = false;
    let initCount = 0;
    const enable = () => queue.run(async () => {
      const decision = krispAttachDecision({
        attachedToTarget: attached,
        processorInitialized: initCount > 0,
      });
      if (decision === "attach") {
        initCount++;
        await new Promise((r) => setTimeout(r, 10));
        attached = true;
      }
      return decision;
    });
    const [first, second] = await Promise.all([enable(), enable()]);
    expect(first).toBe("attach");
    expect(second).toBe("enable-existing");
    expect(initCount).toBe(1);
  });
});

describe("effectiveKrispRequested (failed Krisp -> browser NS capture)", () => {
  it("only counts Krisp while it can still run", () => {
    expect(effectiveKrispRequested("on", true)).toBe(true);
    expect(effectiveKrispRequested("pending", true)).toBe(true);
    expect(effectiveKrispRequested("loading", true)).toBe(true);
    expect(effectiveKrispRequested("failed", true)).toBe(false);
    expect(effectiveKrispRequested("unsupported", true)).toBe(false);
    expect(effectiveKrispRequested("on", false)).toBe(false);
  });
  it("capture processing after failure has browser NS on", () => {
    const processing = micCaptureProcessing(true, effectiveKrispRequested("failed", true));
    expect(processing.noiseSuppression).toBe(true);
    expect(processing.autoGainControl).toBe(false);
  });
});

describe("resumeReachableAudioContexts (Krisp's own context)", () => {
  it("resumes suspended contexts reachable from track/processor, deduped", async () => {
    const mk = (state: string) => {
      const ctx = { state, resume: async () => { ctx.state = "running"; } };
      return ctx;
    };
    const trackCtx = mk("suspended");
    const processorCtx = mk("suspended");
    const running = mk("running");
    const resumed = await resumeReachableAudioContexts([
      { audioContext: trackCtx },
      { audioContext: trackCtx, sdk: { audioContext: processorCtx } },
      running,
      null,
      { audioContext: undefined },
    ]);
    expect(resumed).toBe(2);
    expect(trackCtx.state).toBe("running");
    expect(processorCtx.state).toBe("running");
  });
  it("never throws when resume rejects", async () => {
    await expect(resumeReachableAudioContexts([
      { audioContext: { state: "suspended", resume: async () => { throw new Error("no"); } } },
    ])).resolves.toBe(0);
  });
});
