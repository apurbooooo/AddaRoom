// Fullscreen viewing options: audio ducking, zoom presence, and
// browser-notification decisions. Pure helpers so the state machines
// are unit-testable without LiveKit or a DOM.

export interface ViewingOptions {
  /** Lower stream audio while anyone speaks on mic. */
  voiceDucking: boolean;
  /** Briefly lower stream audio (+ pop) when a chat message arrives. */
  messageDucking: boolean;
}

export const DEFAULT_VIEWING_OPTIONS: ViewingOptions = {
  voiceDucking: true,
  messageDucking: true,
};

export const VIEWING_OPTIONS_KEY = "addaroom-viewing-options";

export function loadViewingOptions(): ViewingOptions {
  try {
    const raw = localStorage.getItem(VIEWING_OPTIONS_KEY);
    if (!raw) return { ...DEFAULT_VIEWING_OPTIONS };
    const parsed = JSON.parse(raw) as Partial<ViewingOptions>;
    return {
      voiceDucking:
        typeof parsed.voiceDucking === "boolean" ? parsed.voiceDucking : DEFAULT_VIEWING_OPTIONS.voiceDucking,
      messageDucking:
        typeof parsed.messageDucking === "boolean" ? parsed.messageDucking : DEFAULT_VIEWING_OPTIONS.messageDucking,
    };
  } catch {
    return { ...DEFAULT_VIEWING_OPTIONS };
  }
}

export function saveViewingOptions(options: ViewingOptions): void {
  try {
    localStorage.setItem(VIEWING_OPTIONS_KEY, JSON.stringify(options));
  } catch {}
}

/** Stream volume multiplier while ducked. */
export const DUCKED_VOLUME = 0.25;
/** Keep ducking this long after speech stops, so pauses don't pump. */
export const VOICE_DUCK_HANGOVER_MS = 800;
/** How long a chat message ducks the stream. */
export const MESSAGE_DUCK_MS = 1500;

export interface DuckingInputs {
  options: ViewingOptions;
  /** Anyone (remote or self) currently speaking on mic. */
  speaking: boolean;
  /** When speech last stopped (ms epoch), or null. */
  speechEndedAt: number | null;
  /** Duck-until timestamp from the latest chat message, or null. */
  messageDuckUntil: number | null;
  now: number;
}

export interface DuckingSpeakerLike {
  /** The local user — their own voice never ducks their own playback. */
  isLocal: boolean;
  /** The 🎬 movie ingress pseudo-participant. */
  isMovie: boolean;
  /** Has an unmuted microphone publication right now. */
  micLive: boolean;
}

/**
 * Who may trigger voice ducking. LiveKit's active-speaker list is
 * driven by audio level on ANY published track, so the movie ingress
 * and a screen-share-audio track count as "speaking" — ducking on
 * them would pin the movie at ducked volume forever. Only a remote
 * human with a live mic ducks the stream.
 */
export function isDuckingSpeaker(speaker: DuckingSpeakerLike): boolean {
  return !speaker.isLocal && !speaker.isMovie && speaker.micLive;
}

/** Target volume multiplier (0..1) for the share/stream audio. */
export function duckTargetVolume(inputs: DuckingInputs): number {
  const { options, speaking, speechEndedAt, messageDuckUntil, now } = inputs;
  const voiceDucked =
    options.voiceDucking &&
    (speaking || (speechEndedAt !== null && now - speechEndedAt < VOICE_DUCK_HANGOVER_MS));
  const messageDucked =
    options.messageDucking && messageDuckUntil !== null && now < messageDuckUntil;
  return voiceDucked || messageDucked ? DUCKED_VOLUME : 1;
}

/**
 * One smoothing step toward the target volume. Exponential approach
 * with a time constant, so ducking fades instead of jumping and the
 * restore is a little slower than the duck.
 */
export function rampVolume(current: number, target: number, elapsedMs: number): number {
  if (elapsedMs <= 0) return current;
  const tauMs = target < current ? 120 : 350;
  const factor = 1 - Math.exp(-elapsedMs / tauMs);
  const next = current + (target - current) * factor;
  return Math.abs(next - target) < 0.005 ? target : Math.min(1, Math.max(0, next));
}

// ---- Zoom presence ----

/** Above this scale a viewer counts as "zooming in". */
export const ZOOM_PRESENCE_THRESHOLD = 1.05;
export const MAX_ZOOM_SCALE = 4;
/** Sharer-side expiry: zoomers vanish without heartbeat. */
export const ZOOM_PRESENCE_TTL_MS = 12000;
/** Viewer heartbeat while zoomed. */
export const ZOOM_HEARTBEAT_MS = 5000;

export function clampZoomScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(MAX_ZOOM_SCALE, Math.max(1, scale));
}

export function isZoomedIn(scale: number): boolean {
  return clampZoomScale(scale) > ZOOM_PRESENCE_THRESHOLD;
}

export interface ZoomerPresence {
  identity: string;
  name: string;
  scale: number;
  expiresAt: number;
}

/** Drop expired zoomers; returns the same array when nothing changed. */
export function pruneZoomers(zoomers: ZoomerPresence[], now: number): ZoomerPresence[] {
  const alive = zoomers.filter((zoomer) => zoomer.expiresAt > now);
  return alive.length === zoomers.length ? zoomers : alive;
}

// ---- Browser notifications ----

export interface NotificationDecisionInputs {
  /** Notification API exists in this browser. */
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  /** Existing sound/notification preferences. */
  masterEnabled: boolean;
  chatEnabled: boolean;
  /** Message is from someone else. */
  fromOther: boolean;
  documentHidden: boolean;
  /** Local user is screen-sharing (likely watching in another app). */
  isSharing: boolean;
}

/**
 * Notify when the tab is hidden, or when the local user is sharing
 * their screen — they're probably in VLC/another app even if this
 * tab is technically visible. Never for own messages or when the
 * user turned chat/master notifications off.
 */
export function shouldShowBrowserNotification(inputs: NotificationDecisionInputs): boolean {
  if (!inputs.supported || inputs.permission !== "granted") return false;
  if (!inputs.masterEnabled || !inputs.chatEnabled || !inputs.fromOther) return false;
  return inputs.documentHidden || inputs.isSharing;
}

export function truncateNotificationBody(text: string, maxChars = 140): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars - 1)}…`;
}

// ---- Stage zoom geometry ----
// Transform is `translate(x, y) scale(scale)` with origin at the stage
// center, over a letterboxed (object-contain) video. Pan is clamped so
// the scaled content always covers the stage: no black gaps, no stuck
// offsets. At scale ~1 everything snaps back to exactly centered.

export interface ZoomTransform {
  scale: number;
  x: number;
  y: number;
}

export interface ZoomBounds {
  /** Stage (container) size in px. */
  containerWidth: number;
  containerHeight: number;
  /** Letterboxed video content size in px at scale 1. */
  contentWidth: number;
  contentHeight: number;
}

/** object-contain content rect size for a video inside a container. */
export function letterboxedContentSize(
  containerWidth: number,
  containerHeight: number,
  videoWidth: number,
  videoHeight: number,
): { contentWidth: number; contentHeight: number } {
  if (containerWidth <= 0 || containerHeight <= 0) return { contentWidth: 0, contentHeight: 0 };
  if (videoWidth <= 0 || videoHeight <= 0) {
    return { contentWidth: containerWidth, contentHeight: containerHeight };
  }
  const fit = Math.min(containerWidth / videoWidth, containerHeight / videoHeight);
  return { contentWidth: videoWidth * fit, contentHeight: videoHeight * fit };
}

/** Clamp scale + pan to bounds; snap to identity near scale 1. */
export function clampZoomTransform(zoom: ZoomTransform, bounds: ZoomBounds): ZoomTransform {
  const scale = clampZoomScale(zoom.scale);
  if (scale <= 1.001 || bounds.containerWidth <= 0 || bounds.containerHeight <= 0) {
    return { scale: 1, x: 0, y: 0 };
  }
  const maxX = Math.max(0, (bounds.contentWidth * scale - bounds.containerWidth) / 2);
  const maxY = Math.max(0, (bounds.contentHeight * scale - bounds.containerHeight) / 2);
  return {
    scale,
    x: Math.min(maxX, Math.max(-maxX, Number.isFinite(zoom.x) ? zoom.x : 0)),
    y: Math.min(maxY, Math.max(-maxY, Number.isFinite(zoom.y) ? zoom.y : 0)),
  };
}

/**
 * Zoom to nextScale keeping the content point under the focal point
 * (relative to stage center) stationary, then clamp pan to bounds.
 */
export function zoomAtPoint(
  zoom: ZoomTransform,
  nextScale: number,
  focalX: number,
  focalY: number,
  bounds: ZoomBounds,
): ZoomTransform {
  const scale = clampZoomScale(nextScale);
  if (scale <= 1.001) return { scale: 1, x: 0, y: 0 };
  const ratio = scale / clampZoomScale(zoom.scale);
  return clampZoomTransform(
    {
      scale,
      x: focalX - (focalX - zoom.x) * ratio,
      y: focalY - (focalY - zoom.y) * ratio,
    },
    bounds,
  );
}
