import { describe, expect, it } from "vitest";
import {
  DEFAULT_SHARE_QUALITY_MODE,
  SHARE_QUALITY_OPTIONS,
  SHARE_QUALITY_STORAGE_KEY,
  getScreenShareOptions,
  getScreenSharePublishOptions,
  loadShareQualityMode,
  saveShareQualityMode,
  shareAudioQuality,
  shouldRenderLiveScreenVideo,
  boostShareAudioSender,
  getDisplayMediaConstraints,
  shareQualityUploadMbps,
  shareQualityOption,
  describeShareAudio,
  getDisplayMediaFallbackConstraints,
  startScreenShareDirect,
} from "@/lib/media-constraints";

describe("screen share capture presets", () => {
  it("requests 1080p at 30fps in High mode", () => {
    expect(getScreenShareOptions("high").resolution).toEqual({
      width: 1920,
      height: 1080,
      frameRate: 30,
    });
  });

  it("offers a separate optional 1080p 60fps request", () => {
    expect(getScreenShareOptions("high60").resolution).toEqual({
      width: 1920,
      height: 1080,
      frameRate: 60,
    });
  });

  it("Auto is an honest 1080p30 capture cap, not 'browser decides'", () => {
    expect(getScreenShareOptions("auto").audio).toMatchObject({ echoCancellation: { exact: false }, channelCount: { ideal: 2 } });
    expect(getScreenShareOptions("auto").resolution).toEqual({ width: 1920, height: 1080, frameRate: 30 });
    expect(shareQualityOption("auto").spec).not.toMatch(/browser decides/i);
  });

  it("upload labels match encoding + simulcast layers + audio", () => {
    expect(shareQualityUploadMbps("high60")).toBeCloseTo(13.992);
    expect(shareQualityUploadMbps("movie")).toBeCloseTo(9.792);
    expect(shareQualityUploadMbps("high")).toBeCloseTo(9.292);
    expect(shareQualityUploadMbps("balanced")).toBeCloseTo(3.292);
    expect(shareQualityUploadMbps("saver")).toBeCloseTo(0.992);
    expect(shareQualityUploadMbps("auto")).toBeNull();
    for (const option of SHARE_QUALITY_OPTIONS) {
      const mbps = shareQualityUploadMbps(option.mode);
      if (mbps !== null) {
        const labelled = Number(option.upload.match(/~([\d.]+)/)?.[1]);
        expect(Math.abs(labelled - mbps)).toBeLessThan(0.15);
      }
    }
  });

  it("display-media constraints carry windowAudio (SDK drops it)", () => {
    const constraints = getDisplayMediaConstraints("movie", false);
    expect(constraints.windowAudio).toBe("system");
    expect(constraints.systemAudio).toBe("include");
    expect(constraints.video).toEqual({
      width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: 30,
    });
    expect(constraints.audio).toMatchObject({
      echoCancellation: { exact: false }, noiseSuppression: { exact: false },
      autoGainControl: { exact: false }, voiceIsolation: { exact: false },
      channelCount: { ideal: 2 }, sampleRate: { ideal: 48000 }, restrictOwnAudio: true,
    });
    expect(getDisplayMediaConstraints("high60", true).video).toEqual({
      width: { max: 1920 }, height: { max: 1080 }, frameRate: 60,
    });
  });

  it("share-audio sender pin sets no video-only degradationPreference", async () => {
    let applied: Record<string, unknown> | null = null;
    const sender = {
      getParameters: () => ({ encodings: [{}] }),
      setParameters: async (params: Record<string, unknown>) => { applied = params; },
    };
    await expect(boostShareAudioSender(sender as never)).resolves.toBe(true);
    expect(applied).not.toHaveProperty("degradationPreference");
    expect((applied as unknown as { encodings: Array<{ maxBitrate: number }> }).encodings[0].maxBitrate).toBe(192_000);
  });

  it("Movie mode captures 1080p30 motion content with clean stereo audio", () => {
    const options = getScreenShareOptions("movie");
    expect(options.resolution).toEqual({ width: 1920, height: 1080, frameRate: 30 });
    expect(options.contentHint).toBe("motion");
    expect(options.systemAudio).toBe("include");
    // APM off at capture time = Discord-grade stereo (research-based).
    expect(options.audio).toEqual({
      echoCancellation: { exact: false },
      noiseSuppression: { exact: false },
      autoGainControl: { exact: false },
      channelCount: { ideal: 2 },
      sampleRate: { ideal: 48000 },
      restrictOwnAudio: true,
      suppressLocalAudioPlayback: false,
      voiceIsolation: { exact: false },
    });
  });

  it("Movie mode publishes 6.5 Mbps with simulcast layers and stereo audio", () => {
    const publish = getScreenSharePublishOptions("movie");
    expect(publish?.screenShareEncoding).toEqual({
      maxBitrate: 6_500_000,
      maxFramerate: 30,
      priority: "high",
    });
    expect(publish?.simulcast).toBe(true);
    expect(publish?.screenShareSimulcastLayers?.map((layer) => [layer.width, layer.height])).toEqual([
      [640, 360],
      [1280, 720],
    ]);
    expect(publish?.audioPreset?.maxBitrate).toBe(192_000);
    expect(publish?.forceStereo).toBe(true);
    expect(publish?.dtx).toBe(false);
    expect(publish?.red).toBe(true);
  });

  it("Auto still publishes clean stereo audio (DTX off, RED on)", () => {
    const publish = getScreenSharePublishOptions("auto");
    expect(publish?.audioPreset?.maxBitrate).toBe(192_000);
    expect(publish?.forceStereo).toBe(true);
    expect(publish?.dtx).toBe(false);
    expect(publish?.red).toBe(true);
  });

  it("defaults to 1080p60, listed first, Movie kept in the picker", () => {
    expect(DEFAULT_SHARE_QUALITY_MODE).toBe("high60");
    expect(SHARE_QUALITY_OPTIONS[0].mode).toBe("high60");
    expect(SHARE_QUALITY_OPTIONS.map((o) => o.mode)).toEqual([
      "high60", "movie", "high", "balanced", "saver", "auto",
    ]);
  });

  it("persists the chosen quality and falls back to 1080p60", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    expect(loadShareQualityMode(storage)).toBe("high60");
    saveShareQualityMode("movie", storage);
    expect(store.get(SHARE_QUALITY_STORAGE_KEY)).toBe("movie");
    expect(loadShareQualityMode(storage)).toBe("movie");
    store.set(SHARE_QUALITY_STORAGE_KEY, "junk");
    expect(loadShareQualityMode(storage)).toBe("high60");
    expect(loadShareQualityMode(null)).toBe("high60");
  });

  it("publishes per-mode encoding with simulcast fallbacks", () => {
    expect(getScreenSharePublishOptions("high60")?.screenShareEncoding).toEqual({
      maxBitrate: 10_000_000, maxFramerate: 60, priority: "high",
    });
    expect(getScreenSharePublishOptions("high60")?.forceStereo).toBe(true);
    expect(getScreenSharePublishOptions("high")?.screenShareEncoding?.maxBitrate).toBe(6_000_000);
    expect(getScreenSharePublishOptions("balanced")?.screenShareEncoding?.maxBitrate).toBe(2_500_000);
    expect(getScreenSharePublishOptions("saver")?.screenShareEncoding?.maxBitrate).toBe(800_000);
    for (const mode of ["high60", "high", "balanced"] as const) {
      expect(getScreenSharePublishOptions(mode)?.simulcast).toBe(true);
      expect(getScreenSharePublishOptions(mode)?.screenShareSimulcastLayers?.length).toBeGreaterThan(0);
    }
  });

  it("never renders the local screen share live (recursion guard)", () => {
    expect(shouldRenderLiveScreenVideo(true, false)).toBe(false);
    expect(shouldRenderLiveScreenVideo(false, false)).toBe(true);
    expect(shouldRenderLiveScreenVideo(false, true)).toBe(true);
    expect(shouldRenderLiveScreenVideo(true, true)).toBe(true);
  });
});

describe("shareAudioQuality", () => {
  it("flags mono/low-rate as poor, stereo 48k as good", () => {
    expect(shareAudioQuality({ channelCount: 1, sampleRate: 48000 })).toBe("poor");
    expect(shareAudioQuality({ channelCount: 2, sampleRate: 16000 })).toBe("poor");
    expect(shareAudioQuality({ channelCount: 2, sampleRate: 48000 })).toBe("good");
    expect(shareAudioQuality(null)).toBe("unknown");
    expect(shareAudioQuality({ channelCount: 2, sampleRate: 48000, echoCancellation: true })).toBe("poor");
    expect(shareAudioQuality({ channelCount: 2, sampleRate: 48000, noiseSuppression: true })).toBe("poor");
  });

  it("diagnostic shows actual capture settings for screenshots", () => {
    expect(describeShareAudio({
      channelCount: 2, sampleRate: 48000, echoCancellation: false,
      noiseSuppression: false, autoGainControl: false, displaySurface: "monitor",
    })).toBe("Share sound: stereo 48kHz · EC off · NS off · AGC off · monitor ✓");
    expect(describeShareAudio({
      channelCount: 1, sampleRate: 48000, echoCancellation: true,
      noiseSuppression: false, autoGainControl: true, displaySurface: "browser",
    })).toContain("⚠️");
  });

  it("fallback constraints are bare-false, system audio kept", () => {
    const fallback = getDisplayMediaFallbackConstraints("movie");
    expect(fallback.audio).toMatchObject({
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      restrictOwnAudio: true,
    });
    expect(fallback.systemAudio).toBe("include");
    expect(fallback.windowAudio).toBe("system");
  });

  it("retries once with bare-false only on OverconstrainedError", async () => {
    const calls: unknown[] = [];
    const fakeTrack = (kind: string) => ({
      kind, contentHint: "", stop: () => {}, readyState: "live",
      addEventListener: () => {}, removeEventListener: () => {},
      getConstraints: () => ({}), applyConstraints: async () => {},
      getSettings: () => kind === "audio"
        ? { channelCount: 2, sampleRate: 48000, echoCancellation: false }
        : { displaySurface: "monitor" },
    });
    const stream = {
      getVideoTracks: () => [fakeTrack("video")],
      getAudioTracks: () => [fakeTrack("audio")],
      getTracks: () => [],
    };
    const participant = { publishTrack: async () => {}, unpublishTrack: async () => {} };
    // LocalAudioTrack construction touches the MediaStream global.
    (globalThis as Record<string, unknown>).MediaStream ??= class {
      constructor(private tracks: unknown[] = []) {}
      getTracks() { return this.tracks; }
      getAudioTracks() { return this.tracks; }
      getVideoTracks() { return this.tracks; }
    };
    const result = await startScreenShareDirect(participant as never, "movie", async (c) => {
      calls.push(c);
      if (calls.length === 1) {
        const err = new Error("exact APM off unsatisfiable");
        err.name = "OverconstrainedError";
        throw err;
      }
      return stream as never;
    });
    expect(calls).toHaveLength(2);
    expect((calls[1] as { audio: Record<string, unknown> }).audio.echoCancellation).toBe(false);
    expect(result.hasAudio).toBe(true);
    expect(result.displaySurface).toBe("monitor");

    // Picker cancel must NOT retry (no second picker).
    let cancelCalls = 0;
    await expect(startScreenShareDirect(participant as never, "movie", async () => {
      cancelCalls += 1;
      const err = new Error("cancelled");
      err.name = "NotAllowedError";
      throw err;
    })).rejects.toThrow("cancelled");
    expect(cancelCalls).toBe(1);
  });
});
