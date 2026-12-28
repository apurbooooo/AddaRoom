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
// layer + 192kbps stereo audio (RED on for loss resilience) (see shareQualityUploadMbps + tests).
// Dynacast usually pauses unwatched layers, so real use is often lower.
export const SHARE_QUALITY_OPTIONS: ShareQualityOption[] = [
  { mode: "high60", name: "High", spec: "1080p · 60fps", upload: "up to ~14.0 Mbps upload", useCase: "Smooth motion, games, scrolling", badge: "Default" },
  { mode: "movie", name: "🎬 Movie", spec: "1080p · 30fps · stereo", upload: "up to ~9.8 Mbps upload", useCase: "Films from VLC or a movie tab" },
  { mode: "high", name: "High", spec: "1080p · 30fps", upload: "up to ~9.3 Mbps upload", useCase: "Sharp text, code, presentations" },
  { mode: "balanced", name: "Balanced", spec: "720p · 30fps", upload: "up to ~3.3 Mbps upload", useCase: "Everyday sharing on normal Wi-Fi" },
  { mode: "saver", name: "Data Saver", spec: "480p · 20fps", upload: "up to ~1.0 Mbps upload", useCase: "Slow or metered connections" },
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
  // getDisplayMedia rejects mandatory min/exact constraints with TypeError.
  // Request unprocessed stereo capture and check the returned track settings.
  const audio = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: 2 },
    sampleRate: { ideal: 48000 },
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
 * DTX must not mangle; RED on so packet loss does not chop music.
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
        audioPreset: { maxBitrate: 192_000, priority: "high" },
        forceStereo: true,
        dtx: false,
        red: true,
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
        audioPreset: { maxBitrate: 192_000, priority: "high" },
        forceStereo: true,
        dtx: false,
        red: true,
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
        audioPreset: { maxBitrate: 192_000, priority: "high" },
        forceStereo: true,
        dtx: false,
        red: true,
      };
    case "balanced":
      return {
        screenShareEncoding: { maxBitrate: 2_500_000, maxFramerate: 30, priority: "medium" },
        simulcast: true,
        screenShareSimulcastLayers: [new VideoPreset(640, 360, 600_000, 30)],
        degradationPreference: "maintain-resolution",
        audioPreset: { maxBitrate: 192_000, priority: "high" },
        forceStereo: true,
        dtx: false,
        red: true,
      };
    case "saver":
      return {
        screenShareEncoding: { maxBitrate: 800_000, maxFramerate: 20, priority: "medium" },
        simulcast: false,
        degradationPreference: "maintain-framerate",
        audioPreset: { maxBitrate: 192_000, priority: "high" },
        forceStereo: true,
        dtx: false,
        red: true,
      };
    case "auto":
    default:
      // Even Auto keeps clean stereo audio publishing (RED on).
      return {
        audioPreset: { maxBitrate: 192_000, priority: "high" },
        forceStereo: true,
        dtx: false,
        red: true,
      };
  }
}

/** Used to explain a video-only share on Firefox. */
export function isFirefoxBrowser(
  ua: string = typeof navigator !== "undefined" ? navigator.userAgent : "",
): boolean {
  return /firefox|fxios/i.test(ua);
}

export interface ShareAudioSettings {
  channelCount?: number;
  sampleRate?: number;
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
  voiceIsolation?: boolean;
  displaySurface?: string;
  source?: "playback input";
}

/**
 * Screenshot-able diagnostic of the ACTUAL capture (getSettings), so a
 * "trash sound" report shows exactly what the browser gave us:
 * e.g. "Share sound: stereo 48kHz · EC off · NS off · AGC off · monitor ✓"
 * APM left on (any of EC/NS/AGC true) is flagged with ⚠️ instead.
 */
export function describeShareAudio(settings: ShareAudioSettings): string {
  const channels = settings.channelCount === 2 ? "stereo" : settings.channelCount === 1 ? "mono" : "audio";
  const rate = settings.sampleRate ? ` ${Math.round(settings.sampleRate / 1000)}kHz` : "";
  const flag = (label: string, value: boolean | undefined) =>
    value === undefined ? null : `${label} ${value ? "ON" : "off"}`;
  const apm = [
    flag("EC", settings.echoCancellation),
    flag("NS", settings.noiseSuppression),
    flag("AGC", settings.autoGainControl),
    flag("VI", settings.voiceIsolation),
  ].filter(Boolean);
  const surface = settings.displaySurface ? ` · ${settings.displaySurface}` : "";
  const source = settings.source ? ` · ${settings.source}` : "";
  const quality = shareAudioQuality(settings);
  const status = quality === "poor" ? " ⚠️" : quality === "good" ? " ✓" : "";
  const tail = apm.length ? ` · ${apm.join(" · ")}` : "";
  return `Share sound: ${channels}${rate}${tail}${surface}${source}${status}`;
}

/** Classify the capture settings exposed by the browser. */
export function shareAudioQuality(settings: ShareAudioSettings | null | undefined): "good" | "poor" | "unknown" {
  if (!settings) return "unknown";
  const processing = [settings.echoCancellation, settings.noiseSuppression, settings.autoGainControl];
  if (settings.voiceIsolation || processing.some((enabled) => enabled === true)) return "poor";
  if (settings.channelCount === 1) return "poor";
  if (settings.sampleRate != null && settings.sampleRate < 44100) return "poor";
  return settings.channelCount === 2 && settings.sampleRate != null && processing.every((enabled) => enabled === false)
    ? "good"
    : "unknown";
}

/** Belt-and-braces: pin the share-audio sender to 192kbps high priority
 *  even if SDK publish options were overridden by defaults. */
export async function boostShareAudioSender(sender: RTCRtpSender | undefined | null): Promise<boolean> {
  if (!sender?.getParameters || !sender.setParameters) return false;
  try {
    const params = sender.getParameters();
    if (!params.encodings?.length) params.encodings = [{}];
    for (const enc of params.encodings) {
      enc.maxBitrate = 192_000;
      enc.priority = "high";
      (enc as { networkPriority?: string }).networkPriority = "high";
    }
    // NOTE: no degradationPreference here — that is a video-sender
    // field; setting it on an audio sender can make setParameters
    // reject and silently lose the whole 192kbps pin.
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
  audio: Record<string, unknown> | false;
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

interface ScreenShareStartOptions {
  getDisplayMedia?: (constraints: DisplayMediaConstraintsLike) => Promise<MediaStream>;
  capturePlayback?: () => Promise<MediaStreamTrack>;
}

function createScreenAudioTrack(audio: MediaStreamTrack): LocalAudioTrack {
  const track = new LocalAudioTrack(audio, undefined, false);
  track.source = Track.Source.ScreenShareAudio;
  try { audio.contentHint = "music"; } catch { /* hint only */ }
  return track;
}

/** Add an explicitly selected playback input to an active video-only share. */
export async function publishScreenPlaybackAudio(
  participant: ScreenSharePublisher,
  mode: ScreenShareQualityMode,
  display: MediaStreamTrack,
  capture: () => Promise<MediaStreamTrack>,
): Promise<ShareAudioSettings> {
  const audio = await capture();
  let track: LocalAudioTrack | undefined;
  let published = false;
  try {
    if (display.readyState !== "live") throw new Error("Screen sharing ended before audio was ready.");
    track = createScreenAudioTrack(audio);
    await participant.publishTrack(track, getScreenSharePublishOptions(mode));
    published = true;
    if (display.readyState !== "live") throw new Error("Screen sharing ended while audio was being published.");
    return audio.getSettings() as ShareAudioSettings;
  } catch (error) {
    if (published && track) await participant.unpublishTrack(track).catch(() => {});
    if (track) track.stop();
    else audio.stop();
    throw error;
  }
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
  {
    getDisplayMedia = (constraints) =>
      navigator.mediaDevices.getDisplayMedia(constraints as DisplayMediaStreamOptions),
    capturePlayback,
  }: ScreenShareStartOptions = {},
): Promise<{ hasAudio: boolean; audioSettings: ShareAudioSettings | null; displaySurface: string | null }> {
  const constraints = getDisplayMediaConstraints(mode);
  const stream = await getDisplayMedia(capturePlayback ? { ...constraints, audio: false } : constraints);
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error("No video track in the screen capture.");
  }
  let audioTrack = stream.getAudioTracks()[0];
  if (capturePlayback) {
    stream.getAudioTracks().forEach((track) => track.stop());
    try {
      audioTrack = await capturePlayback();
    } catch (error) {
      videoTrack.stop();
      throw new Error("Could not capture the selected screen audio input. Check its permissions or choose another input.", { cause: error });
    }
    if (videoTrack.readyState !== "live") {
      audioTrack.stop();
      throw new Error("Screen sharing ended before the audio input was ready.");
    }
  }
  const options = getScreenShareOptions(mode);
  const publishOptions = getScreenSharePublishOptions(mode);
  const localVideo = new LocalVideoTrack(videoTrack, undefined, false);
  localVideo.source = Track.Source.ScreenShare;
  if (options.contentHint) {
    try { videoTrack.contentHint = options.contentHint; } catch { /* hint only */ }
  }
  const localAudio = audioTrack ? createScreenAudioTrack(audioTrack) : null;

  const published: Array<LocalVideoTrack | LocalAudioTrack> = [];
  try {
    await participant.publishTrack(localVideo, publishOptions);
    published.push(localVideo);
    if (localAudio) {
      if (videoTrack.readyState !== "live") throw new Error("Screen sharing ended before audio was published.");
      await participant.publishTrack(localAudio, publishOptions);
      published.push(localAudio);
      if (videoTrack.readyState !== "live") throw new Error("Screen sharing ended while audio was being published.");
    }
  } catch (err) {
    for (const track of published) {
      try { await participant.unpublishTrack(track); } catch { /* best effort */ }
    }
    localVideo.stop();
    localAudio?.stop();
    throw err;
  }
  const audioSettings = audioTrack
    ? (audioTrack.getSettings() as ShareAudioSettings)
    : null;
  const displaySurface =
    (videoTrack.getSettings() as { displaySurface?: string }).displaySurface ?? null;
  return { hasAudio: Boolean(localAudio), audioSettings, displaySurface };
}
