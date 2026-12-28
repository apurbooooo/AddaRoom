"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import type { LocalAudioTrack, Room } from "livekit-client";
import { Track } from "livekit-client";
import type { KrispNoiseFilterProcessor } from "@livekit/krisp-noise-filter";
import { isIOSDevice, isSafariBrowser } from "@/lib/mobile-support";
import {
  createSerialQueue,
  isKrispAlreadyInitializedError,
  isUsableKrispMicTrack,
  krispAttachDecision,
  krispErrorDetail,
  krispProcessorOptions,
  krispToggleAction,
  loadKrispPreference,
  micCaptureProcessing,
  resolveKrispEnableTarget,
  resumeReachableAudioContexts,
  saveKrispPreference,
  shouldIdlePreloadKrisp,
  type KrispState,
} from "@/lib/krisp";

export type { KrispState };

// Module-level cache: the Krisp bundle (model included, several MB) is
// downloaded and the processor constructed at most once per page load,
// across toggles, mic-track changes, and room rejoins.
let krispModulePromise: Promise<typeof import("@livekit/krisp-noise-filter")> | null = null;
let cachedProcessor: KrispNoiseFilterProcessor | null = null;
let cachedProcessorPromise: Promise<KrispNoiseFilterProcessor> | null = null;
// Instances that already went through init() once. The SDK throws
// SDK_ALREADY_INITIALIZED on a second init and destroy() is terminal,
// so an initialized instance may only ever be re-enabled on the track
// it is still attached to — anything else needs a fresh instance.
const initializedProcessors = new WeakSet<KrispNoiseFilterProcessor>();

function loadKrispModule() {
  if (!krispModulePromise) {
    krispModulePromise = import("@livekit/krisp-noise-filter").catch((err) => {
      krispModulePromise = null; // allow retry after a failed download
      throw err;
    });
  }
  return krispModulePromise;
}

function loadKrispProcessor(): Promise<KrispNoiseFilterProcessor> {
  if (cachedProcessor) return Promise.resolve(cachedProcessor);
  // Single-flight: concurrent preload/enable/unmute share one
  // construction instead of racing to build two processors.
  if (!cachedProcessorPromise) {
    cachedProcessorPromise = (async () => {
      const { KrispNoiseFilter, isKrispNoiseFilterSupported } = await loadKrispModule();
      if (typeof isKrispNoiseFilterSupported === "function" && !isKrispNoiseFilterSupported()) {
        throw new Error("KRISP_UNSUPPORTED");
      }
      cachedProcessor = KrispNoiseFilter(
        krispProcessorOptions(
          typeof navigator !== "undefined" ? navigator.hardwareConcurrency : undefined,
          { isIOS: isIOSDevice(), isSafari: isSafariBrowser() },
        ),
      );
      return cachedProcessor;
    })().catch((err) => {
      cachedProcessorPromise = null; // allow retry after a failed load
      throw err;
    });
  }
  return cachedProcessorPromise;
}

/** Drop a failed/poisoned processor so Retry constructs a fresh one. */
async function destroyCachedKrispProcessor(): Promise<void> {
  const proc = cachedProcessor;
  cachedProcessor = null;
  cachedProcessorPromise = null;
  if (proc) {
    try { await proc.destroy(); } catch { /* already broken */ }
  }
}

let sharedAudioContext: AudioContext | null = null;
/**
 * iOS Safari keeps AudioContexts suspended until a user gesture.
 * Krisp's worklet graph inherits that, so resume (creating if needed)
 * inside the toggle/unmute gesture chain before attaching.
 */
async function resumeAudioContext(
  room?: Room | null,
  track?: LocalAudioTrack | null,
  processor?: KrispNoiseFilterProcessor | null,
): Promise<void> {
  // Krisp's worklet runs in the context LiveKit hands to
  // processor.init() (the room/track context), not in a context we
  // create. Resume that one first: room.startAudio() is the SDK's own
  // unlock, and the track/processor probe covers contexts the SDK
  // does not expose. Our shared context is only a last resort.
  try { await room?.startAudio?.(); } catch { /* best effort */ }
  await resumeReachableAudioContexts([track, processor]);
  try {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    if (!sharedAudioContext || sharedAudioContext.state === "closed") {
      sharedAudioContext = new Ctor();
    }
    if (sharedAudioContext.state === "suspended") {
      await sharedAudioContext.resume();
    }
  } catch { /* best effort — processor init will surface real errors */ }
}

const STORAGE_KEY_NR = "addaroom_noise_filter";

function readPersistedNoise(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const stored = localStorage.getItem(STORAGE_KEY_NR);
    return stored === null ? true : stored === "true";
  } catch {
    return true;
  }
}

/**
 * Dynamic environment and browser capability verification for Krisp.
 * Safari versions below 17.4 are unsupported according to LiveKit documentation.
 * Tests capabilities dynamically rather than relying solely on user-agent strings.
 */
export function isKrispDynamicallySupported(env?: {
  win?: any;
  nav?: any;
}): boolean {
  const win = env?.win !== undefined ? env.win : typeof window !== "undefined" ? window : undefined;
  const nav = env?.nav !== undefined ? env.nav : typeof navigator !== "undefined" ? navigator : undefined;

  if (!win || !nav) {
    return false;
  }

  // 1. AudioContext check
  const AudioCtx = win.AudioContext || win.webkitAudioContext;
  if (!AudioCtx) return false;

  // 2. WebAssembly check
  if (typeof WebAssembly === "undefined" || typeof WebAssembly.instantiate !== "function") {
    return false;
  }

  // 3. AudioWorklet check (required for WebRTC track processors)
  if (typeof win.AudioWorkletNode === "undefined") {
    return false;
  }

  // 4. Web Worker check
  if (typeof win.Worker === "undefined") {
    return false;
  }

  // 5. mediaDevices check
  if (!nav.mediaDevices || typeof nav.mediaDevices.getUserMedia !== "function") {
    return false;
  }

  // 6. Safari version check: Safari < 17.4 lacks necessary AudioWorklet support for Krisp
  const isSafari = /^((?!chrome|android).)*safari/i.test(nav.userAgent || "");
  if (isSafari) {
    const versionMatch = (nav.userAgent || "").match(/Version\/(\d+)(?:\.(\d+))?/i);
    if (versionMatch) {
      const major = parseInt(versionMatch[1], 10);
      const minor = parseInt(versionMatch[2] || "0", 10);
      if (major < 17 || (major === 17 && minor < 4)) {
        return false;
      }
    }
  }

  return true;
}

export interface UseNoiseFilterOptions {
  room?: Room | null;
}

export interface UseNoiseFilterResult {
  // 1. Basic WebRTC Noise Suppression
  isNoiseEnabled: boolean;
  isBrowserProcessingSupported: boolean;
  setNoiseEnabled: (enabled: boolean) => void;
  toggleNoise: () => boolean;
  label: string;

  // 2. Enhanced Krisp Noise Cancellation
  krispState: KrispState;
  /** Optimistic user intent: true from the moment they flip it on. */
  isKrispRequested: boolean;
  isKrispSupported: boolean;
  /** Warm the Krisp module/processor in the background (idempotent). */
  preloadKrisp: () => void;
  krispErrorMessage: string | null;
  /** Background preload failed; soft note only, retried on unmute. */
  krispPreloadFailed: boolean;
  toggleKrisp: (overrideTrack?: LocalAudioTrack | null) => Promise<boolean>;
  setKrispEnabled: (enabled: boolean, overrideTrack?: LocalAudioTrack | null) => Promise<boolean>;
  reapplyKrispIfNeeded: (track?: LocalAudioTrack | null) => Promise<void>;
  cleanupKrisp: () => Promise<void>;
}

/**
 * Manages both:
 * 1. Basic browser WebRTC noise suppression (echo cancellation, noise suppression, AGC).
 * 2. Enhanced LiveKit Krisp Noise Cancellation track processor on the LocalAudioTrack.
 */
export function useNoiseFilter(options?: UseNoiseFilterOptions): UseNoiseFilterResult {
  const room = options?.room;
  const roomRef = useRef<Room | null>(room ?? null);

  useEffect(() => {
    roomRef.current = room ?? null;
  }, [room]);

  // 1. Basic WebRTC Noise Reduction
  const [isNoiseEnabled, setIsNoiseEnabled] = useState<boolean>(() => readPersistedNoise());
  const [isBrowserProcessingSupported] = useState(() => {
    if (typeof navigator === "undefined") return true;
    return navigator.mediaDevices?.getSupportedConstraints?.().noiseSuppression ?? true;
  });

  // 2. Krisp Noise Cancellation State
  const [isKrispSupported] = useState(() => isKrispDynamicallySupported());
  const [isKrispRequested, setIsKrispRequested] = useState<boolean>(() => loadKrispPreference());
  const [krispState, setKrispState] = useState<KrispState>(() =>
    !isKrispDynamicallySupported() ? "unsupported" : loadKrispPreference() ? "pending" : "off"
  );
  const [krispErrorMessage, setKrispErrorMessage] = useState<string | null>(null);
  const [krispPreloadFailed, setKrispPreloadFailed] = useState(false);
  const krispStateRef = useRef<KrispState>(krispState);
  useEffect(() => { krispStateRef.current = krispState; }, [krispState]);

  const processorRef = useRef<KrispNoiseFilterProcessor | null>(null);
  const krispRequestedRef = useRef<boolean>(loadKrispPreference());
  // Bumped on every enable/disable so a slow load can be cancelled by
  // toggling off while "loading" instead of the button being dead.
  const krispGenerationRef = useRef(0);
  // All Krisp lifecycle operations (enable/disable/reapply/cleanup)
  // run one at a time. Without this, an unmute-reapply racing a
  // toggle-enable both call track.setProcessor() on the same instance
  // (LiveKit assigns getProcessor() only after init completes) and
  // the second init throws SDK_ALREADY_INITIALIZED.
  const krispQueueRef = useRef(createSerialQueue());
  const isNoiseEnabledRef = useRef(isNoiseEnabled);
  useEffect(() => { isNoiseEnabledRef.current = isNoiseEnabled; }, [isNoiseEnabled]);

  const setKrispRequested = useCallback((requested: boolean) => {
    krispRequestedRef.current = requested;
    setIsKrispRequested(requested);
    saveKrispPreference(requested);
  }, []);

  const preloadKrisp = useCallback(() => {
    if (!isKrispDynamicallySupported()) return;
    if (isIOSDevice()) {
      // iOS: warm only the JS module. Constructing the processor
      // (AudioWorklet/WASM) before a user gesture can leave it in a
      // suspended/broken state that the real enable then inherits —
      // construction is deferred to the toggle/unmute gesture.
      loadKrispModule().catch(() => { setKrispPreloadFailed(true); });
      return;
    }
    // Fire-and-forget warm-up. A preload failure is a soft note only —
    // it must never push a muted mic into the hard error state; the
    // real enable on unmute retries the load.
    loadKrispProcessor()
      .then((processor) => {
        processorRef.current = processor;
        setKrispPreloadFailed(false);
      })
      .catch(() => { setKrispPreloadFailed(true); });
  }, []);

  // Background preload once in a room, at idle time, so the first enable
  // is near-instant. Skipped on Save-Data/slow connections unless the user
  // previously had Krisp on; opening the Audio panel also preloads.
  useEffect(() => {
    if (!room || !isKrispSupported) return;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (!shouldIdlePreloadKrisp({
      supported: isKrispSupported,
      isIOS: isIOSDevice(),
      saveData: connection?.saveData,
      effectiveType: connection?.effectiveType,
      preferenceOn: krispRequestedRef.current,
    })) return;
    let idleId: number | undefined;
    let timer: number | undefined;
    if (typeof window.requestIdleCallback === "function") {
      idleId = window.requestIdleCallback(() => preloadKrisp(), { timeout: 4000 });
    } else {
      timer = window.setTimeout(preloadKrisp, 2500);
    }
    return () => {
      if (idleId !== undefined) window.cancelIdleCallback?.(idleId);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [room, isKrispSupported, preloadKrisp]);

  const setNoiseEnabled = useCallback((enabled: boolean) => {
    // Sync the ref immediately: applyMicNoiseSuppression reads it in
    // the same tick (e.g. turning cancellation off), and the effect
    // mirror only updates after render — that stale read left browser
    // NS on + AGC off after the user switched everything off.
    isNoiseEnabledRef.current = enabled;
    setIsNoiseEnabled(enabled);
    try {
      localStorage.setItem(STORAGE_KEY_NR, String(enabled));
    } catch {}
  }, []);

  const toggleNoise = useCallback(() => {
    const next = !isNoiseEnabled;
    setNoiseEnabled(next);
    return next;
  }, [isNoiseEnabled, setNoiseEnabled]);

  // Raw mic publication track (may be muted/ended) — for cleanup and
  // constraint restore only. Never falls back to other audio
  // publications: screen-share audio is not a microphone.
  const getRawMicrophoneTrack = useCallback((): LocalAudioTrack | null => {
    const currentRoom = roomRef.current;
    if (!currentRoom) return null;
    const pub = currentRoom.localParticipant.getTrackPublication(Track.Source.Microphone);
    if (pub?.track && pub.track.kind === Track.Kind.Audio) {
      return pub.track as LocalAudioTrack;
    }
    return null;
  }, []);

  // A mic track Krisp may attach to right now: published, unmuted,
  // live and enabled. Muted/absent/permission-denied returns null so
  // enabling goes to "pending" instead of failing on attach.
  const getLocalMicrophoneTrack = useCallback((): LocalAudioTrack | null => {
    const currentRoom = roomRef.current;
    if (!currentRoom) return null;
    const pub = currentRoom.localParticipant.getTrackPublication(Track.Source.Microphone);
    if (!pub?.track || pub.isMuted) return null;
    const track = pub.track as LocalAudioTrack;
    return isUsableKrispMicTrack(track) ? track : null;
  }, []);

  // Apply the full mic processing set to the live track (browser NS
  // off while Krisp runs, AGC off while any cancellation is on so the
  // gain never pumps the noise floor up in silence, voice isolation
  // on), then verify via getSettings() and retry with exact
  // constraints if the browser silently ignored the plain form —
  // Chrome does that for NS/AGC on some devices, which left AGC
  // pumping noise even with both cancellations "on".
  const applyMicNoiseSuppression = useCallback(async (track: LocalAudioTrack | null, krispOn: boolean, noiseOverride?: boolean) => {
    const media = track?.mediaStreamTrack;
    if (!media?.applyConstraints) return;
    const wanted = micCaptureProcessing(noiseOverride ?? isNoiseEnabledRef.current, krispOn);
    try {
      await media.applyConstraints(wanted as MediaTrackConstraints);
      const settings = media.getSettings?.() as MediaTrackSettings & { voiceIsolation?: boolean };
      const mismatch =
        (settings?.noiseSuppression !== undefined && settings.noiseSuppression !== wanted.noiseSuppression) ||
        (settings?.autoGainControl !== undefined && settings.autoGainControl !== wanted.autoGainControl) ||
        // AEC off in settings = echo back through this mic; force exact.
        settings?.echoCancellation === false;
      if (mismatch) {
        await media.applyConstraints({
          noiseSuppression: { exact: wanted.noiseSuppression },
          autoGainControl: { exact: wanted.autoGainControl },
          echoCancellation: { exact: true },
        } as MediaTrackConstraints).catch(() => {});
      }
    } catch { /* constraint unsupported — Krisp alone still works */ }
  }, []);

  const setKrispEnabledInternal = useCallback(
    async (enabled: boolean, overrideTrack: LocalAudioTrack | null | undefined, generation: number): Promise<boolean> => {
      if (!enabled) {
        setKrispRequested(false);
        if (processorRef.current) {
          try {
            await processorRef.current.setEnabled(false);
          } catch (err) {
            console.warn("[useNoiseFilter] Failed to disable Krisp processor:", err);
          }
        }
        await applyMicNoiseSuppression(
          isUsableKrispMicTrack(overrideTrack) ? (overrideTrack as LocalAudioTrack) : getRawMicrophoneTrack(),
          false,
        );
        setKrispState(isKrispDynamicallySupported() ? "off" : "unsupported");
        setKrispErrorMessage(null);
        setKrispPreloadFailed(false);
        return false;
      }

      // Optimistic: intent + persisted preference flip immediately.
      setKrispRequested(true);
      setKrispErrorMessage(null);

      if (!isKrispDynamicallySupported()) {
        setKrispRequested(false);
        // Browser NS is the fallback and must actually be ON (pref +
        // live track), not just claimed by the UI.
        setNoiseEnabled(true);
        await applyMicNoiseSuppression(getRawMicrophoneTrack(), false, true);
        setKrispState("unsupported");
        setKrispErrorMessage(
          isIOSDevice()
            ? "Krisp AI isn't supported on this iPhone/iPad browser — browser noise suppression stays on."
            : "Krisp AI cancellation is not supported on this browser (requires Safari 17.4+ or a modern browser with AudioWorklet)."
        );
        return false;
      }

      // Only a live, unmuted mic track may be attached to. A bogus
      // override (e.g. a DOM click event leaking through onClick) or a
      // muted/absent/denied mic resolves to null → pending + preload,
      // never an attach attempt that fails into the error state.
      const targetTrack = resolveKrispEnableTarget(overrideTrack, getLocalMicrophoneTrack());
      if (!targetTrack) {
        setKrispState("pending");
        preloadKrisp();
        return false;
      }

      setKrispState("loading");

      let processor: KrispNoiseFilterProcessor | null = null;
      try {
        await resumeAudioContext(roomRef.current, targetTrack, processorRef.current);
        processor = await loadKrispProcessor();
        if (generation !== krispGenerationRef.current) return false; // cancelled while loading

        // A processor instance initializes exactly once in its life.
        // Still attached to this track → just re-enable. Initialized
        // but attached elsewhere / destroyed by LiveKit on unpublish
        // or disconnect → discard and construct a fresh instance
        // instead of re-initializing (SDK_ALREADY_INITIALIZED).
        if (krispAttachDecision({
          attachedToTarget: targetTrack.getProcessor() === processor,
          processorInitialized: initializedProcessors.has(processor),
        }) === "fresh-processor") {
          await destroyCachedKrispProcessor();
          processor = await loadKrispProcessor();
          if (generation !== krispGenerationRef.current) return false;
        }
        processorRef.current = processor;

        if (targetTrack.getProcessor() !== processor) {
          try {
            await targetTrack.setProcessor(processor);
            initializedProcessors.add(processor);
          } catch (attachErr) {
            if (!isKrispAlreadyInitializedError(attachErr)) throw attachErr;
            // Already initialized means it is running — success, not
            // failure, as long as it is attached to this track (or
            // produced a processed track). Otherwise it is a stale
            // instance: replace it once, automatically, so Retry can
            // never loop into the same error.
            initializedProcessors.add(processor);
            if (targetTrack.getProcessor() !== processor && !processor.processedTrack) {
              await destroyCachedKrispProcessor();
              processor = await loadKrispProcessor();
              processorRef.current = processor;
              await targetTrack.setProcessor(processor);
              initializedProcessors.add(processor);
            }
          }
        }
        // init() may have created/used the worklet context after our
        // first resume; resume the now-reachable contexts again.
        await resumeAudioContext(roomRef.current, targetTrack, processor);
        await processor.setEnabled(true);
        if (generation !== krispGenerationRef.current) {
          await processor.setEnabled(false).catch(() => {});
          return false;
        }

        if (processor.isEnabled()) {
          await applyMicNoiseSuppression(targetTrack, true);
          setKrispState("on");
          setKrispErrorMessage(null);
          setKrispPreloadFailed(false);
          return true;
        }
        throw new Error("Krisp processor attached but isEnabled() returned false.");
      } catch (err: any) {
        if (generation !== krispGenerationRef.current) return false;
        if (!isUsableKrispMicTrack(targetTrack) || !getLocalMicrophoneTrack()) {
          // Mic muted/removed while Krisp was starting: back to
          // pending with a soft note, retry on unmute — no hard error
          // for a mic that isn't on.
          setKrispState("pending");
          setKrispErrorMessage(null);
          setKrispPreloadFailed(true);
          return false;
        }
        console.warn("[useNoiseFilter] Krisp activation failed:", err);
        // Mic keeps working with basic browser NR. Destroy the failed
        // processor so Retry constructs a fresh one instead of
        // re-attaching the same broken instance.
        try {
          if (processor && targetTrack.getProcessor() === processor) {
            await targetTrack.stopProcessor();
          }
        } catch {}
        processorRef.current = null;
        // Destroy only the instance that failed (if it is the cached
        // one) so Retry constructs fresh; never tear down a different
        // working processor.
        if (processor && cachedProcessor === processor) {
          await destroyCachedKrispProcessor();
        }
        // Krisp is not running: browser noise suppression must come
        // back ON on the live track (capture had it off for Krisp)
        // and the saved pref must agree, or the mic has no
        // cancellation while the UI says "Browser noise cancellation
        // on". This also heals a desynced noise pref.
        setNoiseEnabled(true);
        await applyMicNoiseSuppression(targetTrack, false, true);
        if (err?.message === "KRISP_UNSUPPORTED") {
          // Genuinely unsupported (e.g. older iOS Safari): say so
          // honestly and clear the saved preference so it doesn't
          // auto-retry (and re-fail) on every join/unmute.
          setKrispRequested(false);
          setKrispState("unsupported");
          setKrispErrorMessage(
            isIOSDevice()
              ? "Krisp AI isn't supported on this iPhone/iPad browser — browser noise suppression stays on."
              : "Krisp is not supported on this browser according to LiveKit SDK."
          );
        } else {
          setKrispState("failed");
          setKrispErrorMessage(
            `Krisp couldn't start — your mic still works with browser noise reduction. Tap Retry to try again. (${krispErrorDetail(err)})`
          );
        }
        return false;
      }
    },
    [getLocalMicrophoneTrack, getRawMicrophoneTrack, preloadKrisp, setKrispRequested, applyMicNoiseSuppression, setNoiseEnabled]
  );

  const setKrispEnabled = useCallback(
    (enabled: boolean, overrideTrack?: LocalAudioTrack | null): Promise<boolean> => {
      const generation = ++krispGenerationRef.current;
      return krispQueueRef.current.run(() =>
        setKrispEnabledInternal(enabled, overrideTrack, generation),
      );
    },
    [setKrispEnabledInternal],
  );

  const toggleKrisp = useCallback(
    async (overrideTrack?: LocalAudioTrack | null): Promise<boolean> => {
      // Every requested state turns OFF — on/pending/loading (loading
      // is cancellable via the generation counter) and failed (the
      // error state must be escapable; Retry is its own button).
      const action = krispToggleAction(krispStateRef.current, krispRequestedRef.current);
      if (action === "disable") return await setKrispEnabled(false, overrideTrack);
      if (action === "enable") return await setKrispEnabled(true, overrideTrack);
      return false;
    },
    [setKrispEnabled]
  );

  const reapplyKrispIfNeeded = useCallback(
    (track?: LocalAudioTrack | null): Promise<void> => {
      if (!krispRequestedRef.current) return Promise.resolve();
      // Captured, not bumped: if the user toggles off after this
      // reapply was queued, the generation moves and the enable
      // aborts instead of turning Krisp back on.
      const generation = krispGenerationRef.current;
      return krispQueueRef.current.run(async () => {
        if (!krispRequestedRef.current) return;
        const targetTrack = resolveKrispEnableTarget(track, getLocalMicrophoneTrack());
        if (!targetTrack) {
          setKrispState("pending");
          preloadKrisp();
          return;
        }

        const currentProcessor = targetTrack.getProcessor();
        if (currentProcessor && processorRef.current && currentProcessor === processorRef.current) {
          await resumeAudioContext(roomRef.current, targetTrack, processorRef.current);
          if (!processorRef.current.isEnabled()) {
            await processorRef.current.setEnabled(true);
          }
          if (processorRef.current.isEnabled()) {
            await applyMicNoiseSuppression(targetTrack, true);
            setKrispState("on");
            return;
          }
          // Attached but refuses to enable (e.g. LiveKit destroyed it
          // on unpublish/disconnect — destroy is terminal). Fall
          // through: the enable path discards it for a fresh instance.
        }

        await setKrispEnabledInternal(true, targetTrack, generation);
      });
    },
    [getLocalMicrophoneTrack, setKrispEnabledInternal, preloadKrisp, applyMicNoiseSuppression]
  );

  const cleanupKrisp = useCallback((): Promise<void> => {
    // Session cleanup only: the saved preference survives for the next join.
    krispGenerationRef.current++;
    return krispQueueRef.current.run(async () => {
      const proc = processorRef.current;
      processorRef.current = null;

      const track = getRawMicrophoneTrack();
      const attached = track?.getProcessor();
      if (track && attached) {
        // stopProcessor destroys the attached processor; that instance
        // must never be reused (destroy is terminal in the SDK).
        try { await track.stopProcessor(); } catch {}
        if (cachedProcessor === attached) {
          cachedProcessor = null;
          cachedProcessorPromise = null;
        }
      }
      if (proc && cachedProcessor === proc) {
        cachedProcessor = null;
        cachedProcessorPromise = null;
      }
      if (proc) {
        try {
          await proc.destroy();
        } catch (err) {
          console.warn("[useNoiseFilter] Error destroying Krisp processor:", err);
        }
      }
      // A cached instance that was initialized in this session is
      // spent (attached to the leaving room's track or destroyed by
      // LiveKit); drop it so rejoin constructs fresh. A merely
      // preloaded, never-initialized instance stays for instant rejoin.
      if (cachedProcessor && initializedProcessors.has(cachedProcessor)) {
        await destroyCachedKrispProcessor();
      }

      setKrispState(krispRequestedRef.current ? "pending" : "off");
      setKrispErrorMessage(null);
      setKrispPreloadFailed(false);
    });
  }, [getRawMicrophoneTrack]);

  // No destroy on unmount: the cached processor/module make rejoining a
  // room (or remounting this hook) instant. cleanupKrisp() on leave/end
  // is the explicit teardown.

  return {
    isNoiseEnabled,
    isBrowserProcessingSupported,
    setNoiseEnabled,
    toggleNoise,
    label: isNoiseEnabled
      ? "Noise suppression on (echo cancellation on, auto-gain off so noise never pumps)"
      : "Noise suppression off (echo cancellation stays on)",
    krispState,
    isKrispRequested,
    isKrispSupported,
    preloadKrisp,
    krispErrorMessage,
    krispPreloadFailed,
    toggleKrisp,
    setKrispEnabled,
    reapplyKrispIfNeeded,
    cleanupKrisp,
  };
}
