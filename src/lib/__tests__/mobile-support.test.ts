import { describe, expect, it } from "vitest";
import {
  fullscreenStrategy,
  isIOSDevice,
  isIOSWebKit,
  isSafariBrowser,
  SAFE_AREA_CLASSES,
  screenShareSupport,
} from "@/lib/mobile-support";

const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const IPHONE_CHROME =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1";
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const DESKTOP_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

describe("iOS / Safari detection", () => {
  it("detects iPhone Safari and iPhone Chrome (WebKit) as iOS", () => {
    expect(isIOSDevice({ userAgent: IPHONE_SAFARI })).toBe(true);
    expect(isIOSWebKit({ userAgent: IPHONE_CHROME })).toBe(true);
    expect(isSafariBrowser({ userAgent: IPHONE_SAFARI })).toBe(true);
    expect(isSafariBrowser({ userAgent: IPHONE_CHROME })).toBe(false);
  });
  it("detects iPadOS masquerading as MacIntel with touch", () => {
    expect(isIOSDevice({ userAgent: DESKTOP_CHROME, platform: "MacIntel", maxTouchPoints: 5 })).toBe(true);
    expect(isIOSDevice({ userAgent: DESKTOP_CHROME, platform: "MacIntel", maxTouchPoints: 0 })).toBe(false);
  });
  it("does not flag Android or desktop", () => {
    expect(isIOSDevice({ userAgent: ANDROID_CHROME })).toBe(false);
    expect(isIOSDevice({ userAgent: DESKTOP_CHROME })).toBe(false);
  });
});

describe("screenShareSupport", () => {
  it("supported when getDisplayMedia exists", () => {
    expect(screenShareSupport({ getDisplayMedia: () => {} }, { userAgent: DESKTOP_CHROME })).toEqual({
      supported: true,
      reason: null,
    });
  });
  it("iOS: unsupported with an honest explanation and alternatives", () => {
    const result = screenShareSupport({}, { userAgent: IPHONE_SAFARI });
    expect(result.supported).toBe(false);
    expect(result.reason).toContain("iPhone/iPad");
    expect(result.reason).toContain("media queue");
  });
  it("Android Chrome without getDisplayMedia: unsupported, generic reason", () => {
    const result = screenShareSupport(null, { userAgent: ANDROID_CHROME });
    expect(result.supported).toBe(false);
    expect(result.reason).toContain("mobile browser");
  });
});

describe("fullscreenStrategy", () => {
  it("native when available, pseudo-fullscreen otherwise (iOS Safari)", () => {
    expect(fullscreenStrategy(true)).toBe("native");
    expect(fullscreenStrategy(false)).toBe("pseudo");
  });
});

describe("safe-area utilities", () => {
  it("exposes the globals.css class names", () => {
    expect(SAFE_AREA_CLASSES.header).toBe("safe-area-header");
    expect(SAFE_AREA_CLASSES.footer).toBe("safe-area-footer");
    expect(SAFE_AREA_CLASSES.dialogBackdrop).toBe("safe-area-dialog");
    expect(SAFE_AREA_CLASSES.sheet).toBe("safe-area-sheet");
  });
});
