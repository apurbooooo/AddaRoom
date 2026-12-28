import { describe, expect, it } from "vitest";
import {
  DUCKED_VOLUME,
  MESSAGE_DUCK_MS,
  VOICE_DUCK_HANGOVER_MS,
  clampZoomScale,
  duckTargetVolume,
  isDuckingSpeaker,
  isZoomedIn,
  pruneZoomers,
  rampVolume,
  shouldShowBrowserNotification,
  truncateNotificationBody,
  clampZoomTransform,
  letterboxedContentSize,
  zoomAtPoint,
} from "@/lib/viewing-options";

const bothOn = { voiceDucking: true, messageDucking: true };
const base = { options: bothOn, speaking: false, speechEndedAt: null, messageDuckUntil: null, now: 10_000 };

describe("duckTargetVolume", () => {
  it("is full volume when quiet", () => {
    expect(duckTargetVolume(base)).toBe(1);
  });
  it("ducks while anyone speaks, restores after hangover", () => {
    expect(duckTargetVolume({ ...base, speaking: true })).toBe(DUCKED_VOLUME);
    expect(duckTargetVolume({ ...base, speechEndedAt: 10_000 - VOICE_DUCK_HANGOVER_MS + 1 })).toBe(DUCKED_VOLUME);
    expect(duckTargetVolume({ ...base, speechEndedAt: 10_000 - VOICE_DUCK_HANGOVER_MS })).toBe(1);
  });
  it("ducks briefly on message, then restores", () => {
    expect(duckTargetVolume({ ...base, messageDuckUntil: 10_000 + MESSAGE_DUCK_MS })).toBe(DUCKED_VOLUME);
    expect(duckTargetVolume({ ...base, messageDuckUntil: 10_000 })).toBe(1);
  });
  it("respects each toggle independently", () => {
    const voiceOff = { voiceDucking: false, messageDucking: true };
    expect(duckTargetVolume({ ...base, options: voiceOff, speaking: true })).toBe(1);
    expect(duckTargetVolume({ ...base, options: voiceOff, messageDuckUntil: 11_000 })).toBe(DUCKED_VOLUME);
    const messageOff = { voiceDucking: true, messageDucking: false };
    expect(duckTargetVolume({ ...base, options: messageOff, messageDuckUntil: 11_000 })).toBe(1);
    expect(duckTargetVolume({ ...base, options: messageOff, speaking: true })).toBe(DUCKED_VOLUME);
  });
});

describe("rampVolume", () => {
  it("moves smoothly toward target without overshooting", () => {
    let volume = 1;
    for (let i = 0; i < 50; i++) volume = rampVolume(volume, DUCKED_VOLUME, 50);
    expect(volume).toBeCloseTo(DUCKED_VOLUME, 2);
    for (let i = 0; i < 100; i++) volume = rampVolume(volume, 1, 50);
    expect(volume).toBe(1);
  });
  it("ducks faster than it restores", () => {
    const duckStep = 1 - rampVolume(1, DUCKED_VOLUME, 100);
    const restoreStep = rampVolume(DUCKED_VOLUME, 1, 100) - DUCKED_VOLUME;
    expect(duckStep).toBeGreaterThan(restoreStep);
  });
});

describe("zoom presence helpers", () => {
  it("clamps scale and applies threshold", () => {
    expect(clampZoomScale(0.5)).toBe(1);
    expect(clampZoomScale(99)).toBe(4);
    expect(clampZoomScale(Number.NaN)).toBe(1);
    expect(isZoomedIn(1.04)).toBe(false);
    expect(isZoomedIn(1.2)).toBe(true);
  });
  it("prunes expired zoomers only", () => {
    const zoomers = [
      { identity: "a", name: "A", scale: 2, expiresAt: 20_000 },
      { identity: "b", name: "B", scale: 2, expiresAt: 5_000 },
    ];
    expect(pruneZoomers(zoomers, 10_000).map((z) => z.identity)).toEqual(["a"]);
    expect(pruneZoomers(zoomers, 1_000)).toBe(zoomers);
  });
});

describe("shouldShowBrowserNotification", () => {
  const ok = {
    supported: true,
    permission: "granted" as const,
    masterEnabled: true,
    chatEnabled: true,
    fromOther: true,
    documentHidden: true,
    isSharing: false,
  };
  it("notifies when tab hidden", () => {
    expect(shouldShowBrowserNotification(ok)).toBe(true);
  });
  it("notifies while sharing even when tab visible", () => {
    expect(shouldShowBrowserNotification({ ...ok, documentHidden: false, isSharing: true })).toBe(true);
  });
  it("stays quiet when visible and not sharing", () => {
    expect(shouldShowBrowserNotification({ ...ok, documentHidden: false })).toBe(false);
  });
  it("respects permission, prefs, and own messages", () => {
    expect(shouldShowBrowserNotification({ ...ok, permission: "denied" })).toBe(false);
    expect(shouldShowBrowserNotification({ ...ok, permission: "default" })).toBe(false);
    expect(shouldShowBrowserNotification({ ...ok, supported: false, permission: "unsupported" })).toBe(false);
    expect(shouldShowBrowserNotification({ ...ok, masterEnabled: false })).toBe(false);
    expect(shouldShowBrowserNotification({ ...ok, chatEnabled: false })).toBe(false);
    expect(shouldShowBrowserNotification({ ...ok, fromOther: false })).toBe(false);
  });
  it("truncates long bodies", () => {
    expect(truncateNotificationBody("hi  there")).toBe("hi there");
    expect(truncateNotificationBody("x".repeat(200)).length).toBe(140);
  });
});

describe("stage zoom geometry", () => {
  const bounds = { containerWidth: 800, containerHeight: 400, contentWidth: 711, contentHeight: 400 };
  it("letterboxes 16:9 video into a wider stage", () => {
    expect(letterboxedContentSize(800, 400, 1920, 1080)).toEqual({ contentWidth: 711.1111111111111, contentHeight: 400 });
    expect(letterboxedContentSize(400, 800, 1920, 1080).contentWidth).toBe(400);
    expect(letterboxedContentSize(800, 400, 0, 0)).toEqual({ contentWidth: 800, contentHeight: 400 });
  });
  it("snaps to identity at scale 1 and clamps pan to content edges", () => {
    expect(clampZoomTransform({ scale: 1, x: 300, y: -200 }, bounds)).toEqual({ scale: 1, x: 0, y: 0 });
    const clamped = clampZoomTransform({ scale: 2, x: 9999, y: -9999 }, bounds);
    expect(clamped.x).toBeCloseTo((711 * 2 - 800) / 2);
    expect(clamped.y).toBeCloseTo(-200);
    // Content narrower than stage at this scale: no horizontal pan room.
    expect(clampZoomTransform({ scale: 1.05, x: 100, y: 0 }, bounds).x).toBe(0);
  });
  it("zooms around the focal point and resets cleanly", () => {
    const zoomed = zoomAtPoint({ scale: 1, x: 0, y: 0 }, 2, 100, 0, bounds);
    expect(zoomed.scale).toBe(2);
    expect(zoomed.x).toBe(-100); // focal content point stays put
    expect(zoomAtPoint(zoomed, 1, 100, 0, bounds)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(zoomAtPoint(zoomed, 99, 0, 0, bounds).scale).toBe(4);
  });
});

describe("isDuckingSpeaker (movie/share/self never duck)", () => {
  it("only a remote human with a live mic ducks", () => {
    expect(isDuckingSpeaker({ isLocal: false, isMovie: false, micLive: true })).toBe(true);
    expect(isDuckingSpeaker({ isLocal: true, isMovie: false, micLive: true })).toBe(false);
    expect(isDuckingSpeaker({ isLocal: false, isMovie: true, micLive: true })).toBe(false);
    // Share-audio-only "speaker": no live mic publication.
    expect(isDuckingSpeaker({ isLocal: false, isMovie: false, micLive: false })).toBe(false);
  });
});
