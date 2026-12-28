// Viewer-side blast protection for screen-share audio: route the share
// <audio> element through a DynamicsCompressor limiter so a sudden loud
// burst (feedback, gain jump) cannot hit the viewer's ears at full
// clipping level, and fade volume in on attach instead of jumping to 1.

export const LIMITER_THRESHOLD_DB = -12;
export const LIMITER_RATIO = 20;
export const LIMITER_GAIN_CAP = 0.9;
export const ATTACH_RAMP_MS = 300;

interface LimiterGraph {
  ctx: AudioContext;
  gain: GainNode;
}

const graphs = new WeakMap<HTMLAudioElement, LimiterGraph>();

/**
 * Attach the limiter graph to an audio element (once per element —
 * createMediaElementSource throws if called twice). Returns false when
 * WebAudio is unavailable/fails; the element then plays plainly.
 * NOTE: once routed through WebAudio, the element is silent until the
 * context is running — call resumeShareAudio() from a user gesture.
 */
export function ensureShareAudioLimiter(audio: HTMLAudioElement): boolean {
  if (graphs.has(audio)) return true;
  try {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return false;
    const ctx = new Ctor();
    const source = ctx.createMediaElementSource(audio);
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = LIMITER_THRESHOLD_DB;
    limiter.ratio.value = LIMITER_RATIO;
    limiter.knee.value = 0;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.25;
    const gain = ctx.createGain();
    gain.gain.value = LIMITER_GAIN_CAP;
    source.connect(limiter).connect(gain).connect(ctx.destination);
    graphs.set(audio, { ctx, gain });
    return true;
  } catch {
    return false;
  }
}

/** Resume the limiter context (must be called from a user gesture on iOS). */
export async function resumeShareAudio(audio: HTMLAudioElement | null): Promise<void> {
  if (!audio) return;
  const graph = graphs.get(audio);
  if (graph && graph.ctx.state !== "running") {
    try { await graph.ctx.resume(); } catch { /* stays suspended; pill remains */ }
  }
}

export function shareAudioContextRunning(audio: HTMLAudioElement | null): boolean {
  if (!audio) return true;
  const graph = graphs.get(audio);
  return !graph || graph.ctx.state === "running";
}

/** Pure attach fade: volume at elapsedMs into the ramp (0 -> 1). */
export function attachRampVolume(elapsedMs: number): number {
  if (elapsedMs <= 0) return 0;
  if (elapsedMs >= ATTACH_RAMP_MS) return 1;
  return elapsedMs / ATTACH_RAMP_MS;
}
