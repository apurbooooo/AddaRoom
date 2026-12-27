import { describe, expect, it } from "vitest";
import { getScreenShareOptions, getScreenSharePublishOptions } from "@/lib/media-constraints";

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

  it("leaves capture quality to the browser in Auto mode", () => {
    expect(getScreenShareOptions("auto")).toEqual({ audio: true, systemAudio: "include" });
  });

  it("Movie mode captures 1080p30 motion content with clean stereo audio", () => {
    const options = getScreenShareOptions("movie");
    expect(options.resolution).toEqual({ width: 1920, height: 1080, frameRate: 30 });
    expect(options.contentHint).toBe("motion");
    expect(options.systemAudio).toBe("include");
    expect(options.audio).toMatchObject({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 2,
    });
  });

  it("Movie mode publishes 8 Mbps with simulcast layers and stereo audio", () => {
    const publish = getScreenSharePublishOptions("movie");
    expect(publish?.screenShareEncoding).toEqual({
      maxBitrate: 8_000_000,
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
    expect(publish?.red).toBe(false);
  });

  it("other modes keep LiveKit publish defaults", () => {
    for (const mode of ["auto", "high", "high60", "balanced", "saver"] as const) {
      expect(getScreenSharePublishOptions(mode)).toBeUndefined();
    }
  });
});
