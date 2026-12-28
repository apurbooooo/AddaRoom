import { ScreenShareQualityMode } from "@/types";
import {
  LocalAudioTrack,
  LocalVideoTrack,
  ScreenShareCaptureOptions,
  Track,
  TrackPublishOptions,
  VideoPreset,
} from "livekit-client";

export const DEFAULT_SHARE_QUALITY_MODE: ScreenShareQualityMode = "high60";
export const SHARE_QUALITY_STORAGE_KEY = "addaroom-share-quality";

export interface ShareQualityOption {
  mode: ScreenShareQualityMode;
  name: string;
  spec: string;
  upload: string;
  useCase: string;
  badge?: string;
}

/** Picker order: default first, Movie kept prominent, then descending. */
// Upload labels are the honest total: main encoding + every simulcast
// layer + 256kbps stereo audio (see shareQualityUploadMbps + tests).
// Dynacast usually pauses unwatched layers, so real use is often lower.
export const SHARE_QUALITY_OPTIONS: ShareQualityOption[] = [
  { mode: "high60", name: "High", spec: "1080p · 60fps", upload: "up to ~14 Mbps upload", useCase: "Smooth motion, games, scrolling", badge: "Default" },
  { mode: "movie", name: "🎬 Movie", spec: "1080p · 30fps · stereo", upload: "up to ~9.9 Mbps upload", useCase: "Films from VLC or a movie tab" },
  { mode: "high", name: "High", spec: "1080p · 30fps", upload: "up to ~9.4 Mbps upload", useCase: "Sharp text, code, presentations" },
  { mode: "balanced", name: "Balanced", spec: "720p · 30fps", upload: "up to ~3.4 Mbps upload", useCase: "Everyday sharing on normal Wi-Fi" },
  { mode: "saver", name: "Data Saver", spec: "480p · 20fps", upload: "up to ~1.1 Mbps upload", useCase: "Slow or metered connections" },
  // Auto is NOT "browser decides": capture is capped at 1080p30 and the
  // SDK's default screen encoding (1080p15, 2.5 Mbps + a simulcast
  // layer + stereo audio) applies. Label it as what it is.
  { mode: "auto", name: "Auto", spec: "1080p · 30fps capture", upload: "~3–4 Mbps upload", useCase: "Standard quality that adapts to your connection" },
];

export function shareQualityOption(mode: ScreenShareQualityMode): ShareQualityOption {
  return SHARE_QUALITY_OPTIONS.find((o) => o.mode === mode) ?? SHARE_QUALITY_OPTIONS[0];
}

export function isShareQualityMode(value: unknown): value is ScreenShareQualityMode {
  return SHARE_QUALITY_OPTIONS.some((o) => o.mode === value);
}

/** Saved choice wins; first visit (or junk in storage) gets 1080p60. */
export function loadShareQualityMode(
  storage: Pick<Storage, "getItem"> | null | undefined =
    typeof window !== "undefined" ? window.localStorage : null,
): ScreenShareQualityMode {
  try {
    const saved = storage?.getItem(SHARE_QUALITY_STORAGE_KEY);
    return isShareQualityMode(saved) ? saved : DEFAULT_SHARE_QUALITY_MODE;
  } catch {
    return DEFAULT_SHARE_QUALITY_MODE;
  }
}

export function saveShareQualityMode(
  mode: ScreenShareQualityMode,
  storage: Pick<Storage, "setItem"> | null | undefined =
    typeof window !== "undefined" ? window.localStorage : null,
): void {
  try { storage?.setItem(SHARE_QUALITY_STORAGE_KEY, mode); } catch { /* private mode */ }
}

/**
 * Never render the local user's own screen-share track live: when they
 * share their whole screen, that preview is itself captured, producing
 * recursive hall-of-mirrors nesting (worst in fullscreen). Remote shares
 * and the ffmpeg movie tile render live.
 */
export function shouldRenderLiveScreenVideo(isLocal: boolean, isMovieStream: boolean): boolean {
  return !isLocal || isMovieStream;
}

export function isScreenShareSupported(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return false;
  }
  return !!(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === "function");
}

export function getScreenShareOptions(mode: ScreenShareQualityMode): ScreenShareCaptureOptions {
  // Chromium getDisplayMedia silently enables full voice processing
  // (APM: AGC/NS/EC, mono-first) by default — that is why shared movie
  // audio sounded like a voice call with music cut. Reliable stereo
  // (Discord-grade) requires turning APM OFF at capture time with
  // explicit constraints; audio:true keeps APM on, and applyConstraints
  // after capture is too late. restrictOwnAudio keeps the sharer's own
  // voice out of system-audio capture (echo prevention).
  const audio = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: 2,
    sampleRate: 48000,
    restrictOwnAudio: true,
    suppressLocalAudioPlayback: false,
    voiceIsolation: false,
  } as ScreenShareCaptureOptions["audio"];
  const systemAudio = "include" as const;
  // windowAudio:'system' asks Chromium to offer system audio for window
  // shares too (e.g. VLC). WARNING: livekit-client's
  // screenCaptureToDisplayMediaStreamOptions drops this field, so it
  // only reaches the browser via startScreenShareDirect() below, which
  // calls getDisplayMedia itself. Keep both paths in sync.
  const windowAudio = "system" as const;

  switch (mode) {
    case "movie":
      // Films are 24-30fps: cap capture at 1080p30 (no 60fps waste), ask for
      // clean stereo audio with no voice processing, and tell the encoder
      // this is motion content, not text.
      return {
audio,
        systemAudio,
        windowAudio,
        contentHint: "motion",
        resolution: {
          width: 1920,
          height: 1080,
          frameRate: 30,
        },
      } as ScreenShareCaptureOptions;
    case "high":
      return {
        audio,
        systemAudio,
        windowAudio,
        contentHint: "detail",
        resolution: {
          width: 1920,
          height: 1080,
          frameRate: 30,
        },
      } as ScreenShareCaptureOptions;
    case "high60":
      return {
audio,
        systemAudio,
        windowAudio,
        contentHint: "motion",
        resolution: {
          width: 1920,
          height: 1080,
          frameRate: 60,
        },
      } as ScreenShareCaptureOptions;
    case "balanced":
      return {
        audio,
        systemAudio,
        windowAudio,
        contentHint: "detail",
        resolution: {
          width: 1280,
          height: 720,
          frameRate: 30,
        },
      } as ScreenShareCaptureOptions;
    case "saver":
      return {
        audio,
        systemAudio,
        windowAudio,
        contentHint: "detail",
        resolution: {
          width: 854,
          height: 480,
          frameRate: 20,
        },
      } as ScreenShareCaptureOptions;
    case "auto":
    default:
      // Explicit 1080p30 cap — the same default the LiveKit SDK would
      // silently apply — so the picker label stays honest.
      return {
        audio,
        systemAudio,
        windowAudio,
        resolution: { width: 1920, height: 1080, frameRate: 30 },
      } as ScreenShareCaptureOptions;
  }
}

/**
 * Publish options per quality mode. Explicit encoding + simulcast layers
 * so mobile / weak-connection viewers get a lower layer instead of
 * buffering. Auto keeps LiveKit defaults. The same options object is
 * applied by the SDK to both the video and screen-audio tracks; each
 * field only affects its own kind. Movie/High60 get stereo audio that
 * DTX/RED voice tricks must not mangle.
 */
export function getScreenSharePublishOptions(
  mode: ScreenShareQualityMode,
): TrackPublishOptions | undefined {
  switch (mode) {
    case "high60":
      return {
        screenShareEncoding: { maxBitrate: 10_000_000, maxFramerate: 60, priority: "high" },
        simulcast: true,
        screenShareSimulcastLayers: [
          new VideoPreset(640, 360, 800_000, 30),
          new VideoPreset(1280, 720, 3_000_000, 60),
        ],
        degradationPreference: "maintain-framerate",
        audioPreset: { maxBitrate: 256_000, priority: "high" },
        forceStereo: true,
        dtx: false,
        red: false,
      };
    case "movie":
      return {
        screenShareEncoding: { maxBitrate: 6_500_000, maxFramerate: 30, priority: "high" },
        simulcast: true,
        screenShareSimulcastLayers: [
          new VideoPreset(640, 360, 600_000, 30),
          new VideoPreset(1280, 720, 2_500_000, 30),
        ],
        degradationPreference: "maintain-framerate",
        audioPreset: { maxBitrate: 256_000, priority: "high" },
        forceStereo: true,
        dtx: false,
        red: false,
      };
    case "high":
      return {
        screenShareEncoding: { maxBitrate: 6_000_000, maxFramerate: 30, priority: "high" },
        simulcast: true,
        screenShareSimulcastLayers: [
          new VideoPreset(640, 360, 600_000, 30),
          new VideoPreset(1280, 720, 2_500_000, 30),
        ],
        degradationPreference: "maintain-resolution",
        audioPreset: { maxBitrate: 256_000, priority: "high" },
        forceStereo: true,
        dtx: false,
        red: false,
      };
    case "balanced":
      return {
        screenShareEncoding: { maxBitrate: 2_500_000, maxFramerate: 30, priority: "medium" },
        simulcast: true,
        screenShareSimulcastLayers: [new VideoPreset(640, 360, 600_000, 30)],
        degradationPreference: "maintain-resolution",
        audioPreset: { maxBitrate: 256_000, priority: "high" },
        forceStereo: true,
        dtx: false,
        red: false,
      };
    case "saver":
      return {
        screenShareEncoding: { maxBitrate: 800_000, maxFramerate: 20, priority: "medium" },
        simulcast: false,
        degradationPreference: "maintain-framerate",
        audioPreset: { maxBitrate: 256_000, priority: "high" },
        forceStereo: true,
        dtx: false,
        red: false,
      };
    case "auto":
    default:
      // Even Auto keeps clean stereo audio publishing.
      return {
        audioPreset: { maxBitrate: 256_000, priority: "high" },
        forceStereo: true,
        dtx: false,
        red: false,
      };
  }
}

/** Firefox screen-audio capture is notoriously robotic/limited. */
export function isFirefoxBrowser(
  ua: string = typeof navigator !== "undefined" ? navigator.userAgent : "",
): boolean {
  return /firefox|fxios/i.test(ua);
}

/** Human label for the captured share-audio track, for sharer feedback. */
export function describeShareAudio(settings: { channelCount?: number; sampleRate?: number } | null | undefined): string {
  if (!settings) return "Share sound: on";
  const channels = settings.channelCount === 2 ? "stereo" : settings.channelCount === 1 ? "mono" : "audio";
  const rate = settings.sampleRate ? ` ${Math.round(settings.sampleRate / 1000)}kHz` : "";
  return `Share sound: ${channels}${rate} ✓`;
}

/** Discord-grade share audio needs a stereo 48kHz capture; mono or
 *  low-rate captures (typical Firefox) can never sound clear. */
export function shareAudioQuality(settings: { channelCount?: number; sampleRate?: number } | null | undefined): "good" | "poor" | "unknown" {
  if (!settings || (settings.channelCount == null && settings.sampleRate == null)) return "unknown";
  if (settings.channelCount === 1) return "poor";
  if (settings.sampleRate != null && settings.sampleRate < 44100) return "poor";
  return settings.channelCount === 2 ? "good" : "unknown";
}

/** Belt-and-braces: pin the share-audio sender to 256kbps high priority
 *  even if SDK publish options were overridden by defaults. */
export async function boostShareAudioSender(sender: RTCRtpSender | undefined | null): Promise<boolean> {
  if (!sender?.getParameters || !sender.setParameters) return false;
  try {
    const params = sender.getParameters();
    if (!params.encodings?.length) params.encodings = [{}];
    for (const enc of params.encodings) {
      enc.maxBitrate = 256_000;
      enc.priority = "high";
      (enc as { networkPriority?: string }).networkPriority = "high";
    }
    // NOTE: no degradationPreference here — that is a video-sender
    // field; setting it on an audio sender can make setParameters
    // reject and silently lose the whole 256kbps pin.
    await sender.setParameters(params);
    return true;
  } catch { return false; }
}

/**
 * Honest worst-case upload for a mode: main video encoding + all
 * simulcast layers + stereo audio. Null for Auto (SDK defaults).
 */
export function shareQualityUploadMbps(mode: ScreenShareQualityMode): number | null {
  const publish = getScreenSharePublishOptions(mode);
  if (!publish?.screenShareEncoding) return null;
  const layers = publish.simulcast ? (publish.screenShareSimulcastLayers ?? []) : [];
  const total =
    publish.screenShareEncoding.maxBitrate +
    layers.reduce((sum, layer) => sum + layer.encoding.maxBitrate, 0) +
    (publish.audioPreset?.maxBitrate ?? 0);
  return total / 1_000_000;
}

export interface DisplayMediaConstraintsLike {
  audio: Record<string, unknown>;
  video: Record<string, unknown>;
  systemAudio: "include";
  windowAudio: "system";
  [key: string]: unknown;
}

/**
 * The exact constraints handed to getDisplayMedia. Built by us (not the
 * LiveKit SDK) because the SDK's screenCaptureToDisplayMediaStreamOptions
 * silently drops `windowAudio`, so window shares (VLC) never got the
 * system-audio offer. Video size is `ideal` (Safari: `max`), matching
 * what the SDK would have sent, so capture behaviour is unchanged
 * apart from windowAudio actually arriving.
 */
export function getDisplayMediaConstraints(
  mode: ScreenShareQualityMode,
  isSafari = typeof navigator !== "undefined" && /^((?!chrome|android|crios|fxios).)*safari/i.test(navigator.userAgent),
): DisplayMediaConstraintsLike {
  const options = getScreenShareOptions(mode);
  const resolution = options.resolution;
  const video: Record<string, unknown> = resolution
    ? isSafari
      ? {
          width: { max: resolution.width },
          height: { max: resolution.height },
          frameRate: resolution.frameRate,
        }
      : {
          width: { ideal: resolution.width },
          height: { ideal: resolution.height },
          frameRate: resolution.frameRate,
        }
    : true as unknown as Record<string, unknown>;
  return {
    audio: options.audio as Record<string, unknown>,
    video,
    systemAudio: "include",
    windowAudio: "system",
  };
}

interface ScreenSharePublisher {
  publishTrack: (
    track: LocalVideoTrack | LocalAudioTrack,
    options?: TrackPublishOptions,
  ) => Promise<unknown>;
  unpublishTrack: (track: LocalVideoTrack | LocalAudioTrack) => Promise<unknown>;
}

/**
 * Start a screen share by calling getDisplayMedia ourselves and
 * publishing the tracks with publishTrack, bypassing
 * setScreenShareEnabled only for capture (so windowAudio survives).
 * Everything else mirrors the SDK's createScreenTracks: same
 * LocalVideoTrack/LocalAudioTrack construction (userProvidedTrack
 * false, so unpublish stops them), same sources, same contentHint,
 * same publish options for both tracks. Stopping still goes through
 * setScreenShareEnabled(false), and the SDK's own TrackEnded handling
 * unpublishes screen tracks when the browser's "Stop sharing" is used.
 * On any publish failure every captured track is stopped and anything
 * already published is unpublished — never a half-live share.
 */
export async function startScreenShareDirect(
  participant: ScreenSharePublisher,
  mode: ScreenShareQualityMode,
  getDisplayMedia: (constraints: DisplayMediaConstraintsLike) => Promise<MediaStream> =
    (constraints) =>
      navigator.mediaDevices.getDisplayMedia(constraints as DisplayMediaStreamOptions),
): Promise<{ hasAudio: boolean }> {
  const stream = await getDisplayMedia(getDisplayMediaConstraints(mode));
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error("No video track in the screen capture.");
  }
  const options = getScreenShareOptions(mode);
  const publishOptions = getScreenSharePublishOptions(mode);
  const localVideo = new LocalVideoTrack(videoTrack, undefined, false);
  localVideo.source = Track.Source.ScreenShare;
  if (options.contentHint) {
    try { videoTrack.contentHint = options.contentHint; } catch { /* hint only */ }
  }
  const audioTrack = stream.getAudioTracks()[0];
  const localAudio = audioTrack ? new LocalAudioTrack(audioTrack, undefined, false) : null;
  if (localAudio) localAudio.source = Track.Source.ScreenShareAudio;

  const published: Array<LocalVideoTrack | LocalAudioTrack> = [];
  try {
    await participant.publishTrack(localVideo, publishOptions);
    published.push(localVideo);
    if (localAudio) {
      await participant.publishTrack(localAudio, publishOptions);
      published.push(localAudio);
    }
  } catch (err) {
    for (const track of published) {
      try { await participant.unpublishTrack(track); } catch { /* best effort */ }
    }
    localVideo.stop();
    localAudio?.stop();
    throw err;
  }
  return { hasAudio: Boolean(localAudio) };
}
