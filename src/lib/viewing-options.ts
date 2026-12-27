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
