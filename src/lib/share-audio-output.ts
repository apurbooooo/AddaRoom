const ATTACH_RAMP_MS = 300;

/** Fade newly attached screen audio in over the first 300 ms. */
export function attachRampVolume(elapsedMs: number): number {
  return Math.max(0, Math.min(1, elapsedMs / ATTACH_RAMP_MS));
}
