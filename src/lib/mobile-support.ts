/**
 * Pure platform/support helpers for mobile browsers and installed PWAs
 * (notably iPhone Safari "Add to Home Screen", which runs standalone
 * with the status bar overlaid on the page — safe-area insets in
 * globals.css keep UI clear of the notch/home indicator).
 */

export interface PlatformEnv {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
}

function envOrNavigator(env?: PlatformEnv): Required<PlatformEnv> {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  return {
    userAgent: env?.userAgent ?? nav?.userAgent ?? "",
    platform: env?.platform ?? nav?.platform ?? "",
    maxTouchPoints: env?.maxTouchPoints ?? nav?.maxTouchPoints ?? 0,
  };
}

/** iPhone/iPod, and iPad (including iPadOS reporting as MacIntel + touch). */
export function isIOSDevice(env?: PlatformEnv): boolean {
  const { userAgent, platform, maxTouchPoints } = envOrNavigator(env);
  if (/iPhone|iPad|iPod/i.test(userAgent)) return true;
  return platform === "MacIntel" && maxTouchPoints > 1;
}

/** Safari proper (not Chrome/Firefox/Edge shells, which on iOS are WebKit too). */
export function isSafariBrowser(env?: PlatformEnv): boolean {
  const { userAgent } = envOrNavigator(env);
  return /Safari/i.test(userAgent) && !/Chrome|Chromium|CriOS|FxiOS|EdgiOS|OPiOS/i.test(userAgent);
}

/** Any iOS browser is WebKit under the hood, with Safari's limits. */
export function isIOSWebKit(env?: PlatformEnv): boolean {
  return isIOSDevice(env);
}

export interface ScreenShareSupport {
  supported: boolean;
  /** Why not, in user terms; null when supported. */
  reason: string | null;
}

/**
 * Screen capture via getDisplayMedia does not exist on iOS Safari/PWA
 * or Android Chrome — those users can watch shares but never start
 * one from the phone browser. Detect honestly instead of offering a
 * dead Share button.
 */
export function screenShareSupport(
  mediaDevices?: { getDisplayMedia?: unknown } | null,
  env?: PlatformEnv,
): ScreenShareSupport {
  const devices =
    mediaDevices !== undefined
      ? mediaDevices
      : typeof navigator !== "undefined"
        ? navigator.mediaDevices
        : null;
  if (devices && typeof devices.getDisplayMedia === "function") {
    return { supported: true, reason: null };
  }
  if (isIOSDevice(env)) {
    return {
      supported: false,
      reason:
        "Screen sharing isn't available in iPhone/iPad browsers — Apple doesn't allow web apps to capture the screen. You can still watch everyone else's share fullscreen, add a video link to the media queue, or share from a computer.",
    };
  }
  return {
    supported: false,
    reason:
      "Screen sharing isn't available in this mobile browser. You can still watch everyone else's share fullscreen, add a video link to the media queue, or share from a computer.",
  };
}

export type FullscreenStrategy = "native" | "pseudo";

/**
 * iOS Safari has no element.requestFullscreen for divs (video-only
 * webkitEnterFullscreen, which would drop our chat overlay/controls),
 * so the stage falls back to a fixed-position pseudo-fullscreen.
 * Everywhere else prefer native, with pseudo as the catch fallback.
 */
export function fullscreenStrategy(hasNativeFullscreen: boolean): FullscreenStrategy {
  return hasNativeFullscreen ? "native" : "pseudo";
}

/** Safe-area padding utilities (defined in globals.css). */
export const SAFE_AREA_CLASSES = {
  /** Top bar below the status bar/notch, sides clear of the notch in landscape. */
  header: "safe-area-header",
  /** Bottom bar above the home indicator, sides clear in landscape. */
  footer: "safe-area-footer",
  /** Centered dialog backdrop: content never under notch/home indicator. */
  dialogBackdrop: "safe-area-dialog",
  /** Bottom sheet: horizontal insets for landscape notch. */
  sheet: "safe-area-sheet",
} as const;
