"use client";

import { useState, useCallback, useEffect } from "react";

interface UseFullscreenReturn {
  isFullscreen: boolean;
  toggleFullscreen: () => void;
  isSupported: boolean;
}

/**
 * Manages browser fullscreen state. iOS Safari has no element
 * fullscreen for divs, so there the room shell goes pseudo-fullscreen
 * (fixed, safe-area padded, via a class on <html>) instead of the
 * button being dead.
 */
type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type WebkitElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

export function useFullscreen(): UseFullscreenReturn {
  const hasNativeFullscreen =
    typeof document !== "undefined" &&
    (typeof document.documentElement.requestFullscreen === "function" ||
      typeof (document.documentElement as WebkitElement).webkitRequestFullscreen ===
        "function");
  // Pseudo-fullscreen fallback means the toggle always does something.
  const isSupported = true;

  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isPseudoFullscreen, setIsPseudoFullscreen] = useState(false);
  const isFullscreen = isNativeFullscreen || isPseudoFullscreen;

  useEffect(() => {
    if (!hasNativeFullscreen) return;
    const handler = () => {
      setIsNativeFullscreen(
        !!(document.fullscreenElement ||
          (document as WebkitDocument).webkitFullscreenElement),
      );
    };
    document.addEventListener("fullscreenchange", handler);
    document.addEventListener("webkitfullscreenchange", handler);
    return () => {
      document.removeEventListener("fullscreenchange", handler);
      document.removeEventListener("webkitfullscreenchange", handler);
    };
  }, [hasNativeFullscreen]);

  useEffect(() => {
    document.documentElement.classList.toggle("addaroom-pseudo-fullscreen", isPseudoFullscreen);
    if (!isPseudoFullscreen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIsPseudoFullscreen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
      document.documentElement.classList.remove("addaroom-pseudo-fullscreen");
    };
  }, [isPseudoFullscreen]);

  const toggleFullscreen = useCallback(async () => {
    if (isPseudoFullscreen) {
      setIsPseudoFullscreen(false);
      return;
    }
    if (!hasNativeFullscreen) {
      setIsPseudoFullscreen(true);
      return;
    }
    try {
      const doc = document as WebkitDocument;
      const root = document.documentElement as WebkitElement;
      if (!document.fullscreenElement && !doc.webkitFullscreenElement) {
        if (typeof root.requestFullscreen === "function") {
          await root.requestFullscreen();
        } else {
          await root.webkitRequestFullscreen?.();
        }
      } else if (typeof document.exitFullscreen === "function") {
        await document.exitFullscreen();
      } else {
        await doc.webkitExitFullscreen?.();
      }
    } catch (err) {
      console.warn("[useFullscreen] Native fullscreen failed, using pseudo-fullscreen:", err);
      setIsPseudoFullscreen(true);
    }
  }, [hasNativeFullscreen, isPseudoFullscreen]);

  return { isFullscreen, toggleFullscreen, isSupported };
}
