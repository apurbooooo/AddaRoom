/**
 * Pure helpers for Krisp AI noise cancellation: preference persistence,
 * background-preload gating, processor options, and avoiding double
 * noise suppression (browser NS + Krisp) on the mic track.
 */

export const KRISP_STORAGE_KEY = "addaroom_krisp_enabled";

/**
 * Saved preference wins; first-time users default ON — noise
 * cancellation is the expected default, and an explicit "false"
 * (user turned it off) is always respected.
 */
export function loadKrispPreference(
  storage: Pick<Storage, "getItem"> | null | undefined =
    typeof window !== "undefined" ? window.localStorage : null,
): boolean {
  try {
    return storage?.getItem(KRISP_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function saveKrispPreference(
  enabled: boolean,
  storage: Pick<Storage, "setItem"> | null | undefined =
    typeof window !== "undefined" ? window.localStorage : null,
): void {
  try {
    storage?.setItem(KRISP_STORAGE_KEY, String(enabled));
  } catch {
    /* private mode */
  }
}

export interface KrispPreloadGateInput {
  supported: boolean;
  /** iOS WebKit: never construct the processor before a user gesture. */
  isIOS?: boolean;
  /** navigator.connection.saveData */
  saveData?: boolean;
  /** navigator.connection.effectiveType: "slow-2g" | "2g" | "3g" | "4g" */
  effectiveType?: string;
  /** User previously turned Krisp on — preload regardless of connection. */
  preferenceOn?: boolean;
}

/**
 * Idle-preload the Krisp module (several MB with the model) only when it
 * won't hurt: supported browser, no Save-Data, not on a slow connection.
 * Explicit user intent (saved preference, opening the Audio panel, turning
 * it on) bypasses this gate — see preloadKrisp() callers.
 */
export function shouldIdlePreloadKrisp(input: KrispPreloadGateInput): boolean {
  if (!input.supported) return false;
  // iOS Safari/PWA: constructing the Krisp processor (AudioWorklet +
  // WASM) before a user gesture can poison the cached processor so the
  // real enable on unmute fails. Idle preload is skipped entirely;
  // construction is deferred to the toggle/unmute gesture.
  if (input.isIOS) return false;
  if (input.preferenceOn) return true;
  if (input.saveData) return false;
  if (input.effectiveType === "slow-2g" || input.effectiveType === "2g" || input.effectiveType === "3g") {
    return false;
  }
  return true;
}

export interface KrispProcessorOptions {
  quality: "low" | "medium" | "high";
  bufferOverflowMs?: number;
  bufferDropMs?: number;
}

export interface KrispPlatformEnv {
  isIOS?: boolean;
  isSafari?: boolean;
}

/**
 * Lowest-latency supported config that keeps quality:
 * - quality "high" on capable machines (stronger noise removal), scaled
 *   down on weak devices so encoding never falls behind realtime.
 * - bufferOverflowMs at the 50ms floor (SDK default 200ms) so overload is
 *   surfaced/flushed early instead of accumulating delay.
 * - bufferDropMs 250ms caps worst-case added latency (SDK default flush
 *   threshold is 500ms); frames are dropped rather than played late.
 */
export function krispProcessorOptions(
  hardwareConcurrency?: number,
  platform?: KrispPlatformEnv,
): KrispProcessorOptions {
  // iOS WebKit (Safari + installed PWA): the conservative path. Low
  // model quality (iPhones report many cores but thermal/CPU headroom
  // for realtime WASM is smaller, and "high" can fall behind realtime)
  // and SDK-default buffering — the custom tight buffer options are
  // one more init variable on a platform where init is already flaky.
  if (platform?.isIOS || platform?.isSafari) {
    return { quality: "low" };
  }
  const cores = hardwareConcurrency ?? 4;
  return {
    // "high" on any normal desktop (>=4 cores): strongest noise
    // removal. Buffers slightly relaxed from the 50ms floor — the
    // tightest settings dropped frames under load, heard as noise
    // pumping in and out; 100/300 stays low-latency but stable.
    quality: cores >= 4 ? "high" : "low",
    bufferOverflowMs: 100,
    bufferDropMs: 300,
  };
}

/** Short "Name: message" detail for diagnosing a failed Krisp start. */
export function krispErrorDetail(err: unknown): string {
  if (!err) return "unknown error";
  const name = (err as { name?: string })?.name;
  const message = (err as { message?: string })?.message ?? String(err);
  const detail = name && name !== "Error" ? `${name}: ${message}` : message;
  return detail.length > 160 ? `${detail.slice(0, 157)}…` : detail;
}

/**
 * While Krisp is requested/on, browser noiseSuppression should be off:
 * stacking both smears speech and adds processing. Echo cancellation and
 * AGC stay on regardless (handled by capture options, not here).
 */
export function micNoiseSuppression(browserNoiseEnabled: boolean, krispRequested: boolean): boolean {
  return browserNoiseEnabled && !krispRequested;
}

export interface MicCaptureProcessing {
  noiseSuppression: boolean;
  // Exact, not ideal: a plain `true` is only a preference and some
  // browsers/devices silently capture without AEC, which is heard as
  // the other side's speakers echoing back through this mic.
  echoCancellation: { exact: true };
  autoGainControl: boolean;
  voiceIsolation: boolean;
}

/**
 * Mic capture processing for maximum noise removal without pumping:
 * - Krisp on: browser NS off (Krisp replaces it; stacking smears).
 * - AGC OFF whenever any noise cancellation is on: AGC rides the
 *   gain up during silence, lifting the noise floor until it is
 *   audible, then drops it when speech starts — exactly the
 *   "background noise suddenly comes and goes" pumping. AGC only
 *   stays on when the user turned all cancellation off.
 * - Echo cancellation always on (speaker users).
 * - voiceIsolation on with cancellation: Chrome's built-in voice
 *   isolation, previously lost because our audioCaptureDefaults
 *   replaced LiveKit's defaults wholesale.
 */
export function micCaptureProcessing(
  browserNoiseEnabled: boolean,
  krispRequested: boolean,
): MicCaptureProcessing {
  const cancellationOn = browserNoiseEnabled || krispRequested;
  return {
    noiseSuppression: micNoiseSuppression(browserNoiseEnabled, krispRequested),
    echoCancellation: { exact: true },
    autoGainControl: !cancellationOn,
    voiceIsolation: cancellationOn,
  };
}

/** Krisp lifecycle: "pending" = requested ON but mic muted/absent. */
export type KrispState = "off" | "pending" | "loading" | "on" | "unsupported" | "failed";

/**
 * What clicking the Krisp toggle should do. Every requested state —
 * including "failed" — turns OFF (preference cleared); retrying a failed
 * start is a separate explicit action, never the toggle itself, so the
 * error state is always escapable in one click. "unsupported" only
 * allows clearing a saved preference.
 */
export function krispToggleAction(
  state: KrispState,
  requested: boolean,
): "enable" | "disable" | "none" {
  if (state === "on" || state === "pending" || state === "loading" || state === "failed") {
    return "disable";
  }
  if (state === "unsupported") return requested ? "disable" : "none";
  return requested ? "disable" : "enable";
}

/**
 * What the bottom NR/Krisp pill controls. While Krisp is requested in
 * any form (on/pending/loading/failed) the pill is the Krisp switch —
 * it must never silently flip basic browser NR underneath a Krisp
 * label or error. Only with Krisp fully off does it toggle basic NR.
 */
export function noisePillAction(
  state: KrispState,
  requested: boolean,
): "krisp" | "basic-noise" {
  if (requested || state === "on" || state === "pending" || state === "loading" || state === "failed") {
    return "krisp";
  }
  return "basic-noise";
}

export interface KrispTrackLike {
  getProcessor?: unknown;
  setProcessor?: unknown;
  mediaStreamTrack?: {
    readyState?: string;
    enabled?: boolean;
    muted?: boolean;
  } | null;
}

/**
 * A track Krisp may attach to right now: a real LiveKit local audio
 * track (processor API present — this rejects stray values like a DOM
 * click event passed as an override) whose media track is live,
 * enabled, and not source-muted. Anything else (muted, never
 * published, permission denied, ended) means "pending": preload only,
 * never attempt attach/init that could fail into the error state.
 */
export function isUsableKrispMicTrack(track: unknown): boolean {
  if (!track || typeof track !== "object") return false;
  const candidate = track as KrispTrackLike;
  if (typeof candidate.getProcessor !== "function") return false;
  if (typeof candidate.setProcessor !== "function") return false;
  const media = candidate.mediaStreamTrack;
  if (!media) return false;
  if (media.readyState !== undefined && media.readyState !== "live") return false;
  if (media.enabled === false) return false;
  if (media.muted === true) return false;
  return true;
}

/**
 * Resolve the enable target: a usable override wins; an unusable or
 * bogus override (e.g. a click event) falls back to the room's mic
 * track; no usable track at all returns null → caller goes pending.
 */
export function resolveKrispEnableTarget<T>(
  overrideTrack: T | null | undefined,
  roomMicTrack: T | null | undefined,
): T | null {
  if (isUsableKrispMicTrack(overrideTrack)) return overrideTrack as T;
  if (isUsableKrispMicTrack(roomMicTrack)) return roomMicTrack as T;
  return null;
}

/**
 * Krisp processor lifecycle (from @livekit/krisp-noise-filter 0.4.5
 * dist source): a processor instance can be initialized exactly once.
 * `track.setProcessor(p)` calls `p.init()`, which calls the inner
 * KrispSDK.init(); a second init on the same instance throws
 * SDK_ALREADY_INITIALIZED. `destroy()`/`dispose()` is terminal — the
 * disposed flag is never reset, so a destroyed instance can never
 * setEnabled(true) again. LiveKit also destroys the processor itself
 * on stopProcessor/unpublish/disconnect. Consequences:
 * - never setProcessor() an instance that was already initialized
 *   unless it is still attached to that exact track (then just
 *   setEnabled(true));
 * - an initialized instance not attached to the target track (device
 *   switch, rejoin, LiveKit destroyed it behind our back) must be
 *   discarded and replaced with a fresh instance;
 * - concurrent enable/reapply calls must be serialized, because
 *   LiveKit only assigns track.getProcessor() after init completes,
 *   so two racing enables both pass the "not attached yet" check and
 *   the second init throws SDK_ALREADY_INITIALIZED.
 */
export type KrispAttachDecision = "enable-existing" | "attach" | "fresh-processor";

export function krispAttachDecision(input: {
  /** targetTrack.getProcessor() === processor */
  attachedToTarget: boolean;
  /** This instance already went through init() once. */
  processorInitialized: boolean;
}): KrispAttachDecision {
  if (input.attachedToTarget) return "enable-existing";
  if (input.processorInitialized) return "fresh-processor";
  return "attach";
}

/** The SDK's double-init error — means "already running", not broken. */
export function isKrispAlreadyInitializedError(err: unknown): boolean {
  const message = (err as { message?: string })?.message ?? "";
  return message.includes("SDK_ALREADY_INITIALIZED");
}

/**
 * Serializes async lifecycle operations (enable/disable/reapply/
 * cleanup) so they run one at a time in call order. A rejected
 * operation does not break the chain for later ones.
 */
export function createSerialQueue(): {
  run: <T>(operation: () => Promise<T>) => Promise<T>;
} {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(operation: () => Promise<T>): Promise<T> {
      const result = tail.then(operation, operation);
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}

/**
 * Krisp counts as "requested" for capture constraints only while it can
 * still actually run. After a failure / on an unsupported browser the
 * mic must capture with browser noise suppression ON — capturing with
 * NS off (because the preference is still saved) and no Krisp running
 * leaves the mic with no cancellation at all while the UI claims
 * "Browser noise cancellation on".
 */
export function effectiveKrispRequested(state: KrispState, requested: boolean): boolean {
  return requested && state !== "failed" && state !== "unsupported";
}

export interface AudioContextLike {
  state: string;
  resume: () => Promise<void>;
}

/**
 * Find every AudioContext reachable from a mic track / Krisp processor
 * and resume the suspended ones. The Krisp worklet runs in the context
 * LiveKit passes to processor.init() — the room/track context, NOT a
 * context we create ourselves — so resuming only our own shared context
 * (the old behaviour) left Krisp's graph suspended on iOS. The track's
 * context is a runtime property (protected in the SDK types); probe it
 * and the processor's known shapes defensively, dedupe, and never throw.
 */
export async function resumeReachableAudioContexts(
  candidates: Array<unknown>,
): Promise<number> {
  const contexts = new Set<AudioContextLike>();
  const consider = (value: unknown) => {
    const ctx = value as AudioContextLike | null | undefined;
    if (ctx && typeof ctx.resume === "function" && typeof ctx.state === "string") {
      contexts.add(ctx);
    }
  };
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const obj = candidate as Record<string, unknown>;
    consider(obj);
    consider(obj.audioContext);
    consider(obj.ctx);
    consider(obj.context);
    const sdk = obj.sdk as Record<string, unknown> | undefined;
    if (sdk) {
      consider(sdk.audioContext);
      consider(sdk.ctx);
      consider(sdk.context);
    }
    const localTrack = obj.localTrack as Record<string, unknown> | undefined;
    if (localTrack) consider(localTrack.audioContext);
  }
  let resumed = 0;
  for (const ctx of contexts) {
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
        resumed += 1;
      } catch { /* best effort — init surfaces real errors */ }
    }
  }
  return resumed;
}
