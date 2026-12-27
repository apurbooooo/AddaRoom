import { ScreenShareQualityMode } from "@/types";
import {
  ScreenShareCaptureOptions,
  TrackPublishOptions,
  VideoPreset,
} from "livekit-client";

export function isScreenShareSupported(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return false;
  }
  return !!(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === "function");
}

export function getScreenShareOptions(mode: ScreenShareQualityMode): ScreenShareCaptureOptions {
  // Ask the browser picker to offer system/tab audio. The browser still decides
  // whether the selected source can provide an audio track.
  const audio = true;
  const systemAudio = "include" as const;

  switch (mode) {
    case "movie":
      // Films are 24-30fps: cap capture at 1080p30 (no 60fps waste), ask for
      // clean stereo audio with no voice processing, and tell the encoder
      // this is motion content, not text.
      return {
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 2,
        },
        systemAudio,
        contentHint: "motion",
        resolution: {
          width: 1920,
          height: 1080,
          frameRate: 30,
        },
      };
    case "high":
      return {
        audio,
        systemAudio,
        resolution: {
          width: 1920,
          height: 1080,
          frameRate: 30,
        },
      };
    case "high60":
      return {
        audio,
        systemAudio,
        resolution: {
          width: 1920,
          height: 1080,
          frameRate: 60,
        },
      };
    case "balanced":
      return {
        audio,
        systemAudio,
        resolution: {
          width: 1280,
          height: 720,
          frameRate: 30,
        },
      };
    case "saver":
      return {
        audio,
        systemAudio,
        resolution: {
          width: 854,
          height: 480,
          frameRate: 20,
        },
      };
    case "auto":
    default:
      // Leave capture selection to the browser and the user's display picker.
      return { audio, systemAudio };
  }
}

/**
 * Publish options for a screen share. Only Movie mode overrides the LiveKit
 * defaults: a high-bitrate 1080p30 main layer with simulcast fallbacks so
 * mobile / weak-connection viewers get a lower layer instead of buffering,
 * plus stereo movie audio that DTX/RED voice tricks must not mangle.
 * The same options object is applied by the SDK to both the video and the
 * screen-audio track; each field only affects its own kind.
 */
export function getScreenSharePublishOptions(
  mode: ScreenShareQualityMode,
): TrackPublishOptions | undefined {
  if (mode !== "movie") return undefined;
  return {
    screenShareEncoding: {
      maxBitrate: 8_000_000,
      maxFramerate: 30,
      priority: "high",
    },
    simulcast: true,
    // Ordered lowest to highest, per the SDK.
    screenShareSimulcastLayers: [
      new VideoPreset(640, 360, 600_000, 30),
      new VideoPreset(1280, 720, 2_500_000, 30),
    ],
    // Films: keep the frame rate smooth, let resolution dip first.
    degradationPreference: "maintain-framerate",
    audioPreset: { maxBitrate: 192_000, priority: "high" },
    forceStereo: true,
    dtx: false,
    red: false,
  };
}
