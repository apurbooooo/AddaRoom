/**
 * Pure helpers for Krisp AI noise cancellation: preference persistence,
 * background-preload gating, processor options, and avoiding double
 * noise suppression (browser NS + Krisp) on the mic track.
 */

export const KRISP_STORAGE_KEY = "addaroom_krisp_enabled";

/** Saved preference wins; first-time users default OFF (bandwidth/CPU). */
export function loadKrispPreference(
  storage: Pick<Storage, "getItem"> | null | undefined =
    typeof window !== "undefined" ? window.localStorage : null,
): boolean {
  try {
    return storage?.getItem(KRISP_STORAGE_KEY) === "true";
  } catch {
    return false;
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
  if (input.preferenceOn) return true;
  if (input.saveData) return false;
  if (input.effectiveType === "slow-2g" || input.effectiveType === "2g" || input.effectiveType === "3g") {
    return false;
  }
  return true;
}

export interface KrispProcessorOptions {
  quality: "low" | "medium" | "high";
  bufferOverflowMs: number;
  bufferDropMs: number;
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
export function krispProcessorOptions(hardwareConcurrency?: number): KrispProcessorOptions {
  const cores = hardwareConcurrency ?? 4;
  return {
    quality: cores >= 8 ? "high" : cores >= 4 ? "medium" : "low",
    bufferOverflowMs: 50,
    bufferDropMs: 250,
  };
}

/**
 * While Krisp is requested/on, browser noiseSuppression should be off:
 * stacking both smears speech and adds processing. Echo cancellation and
 * AGC stay on regardless (handled by capture options, not here).
 */
export function micNoiseSuppression(browserNoiseEnabled: boolean, krispRequested: boolean): boolean {
  return browserNoiseEnabled && !krispRequested;
}
