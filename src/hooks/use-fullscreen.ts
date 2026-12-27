"use client";

import { useState, useCallback, useEffect } from "react";

interface UseFullscreenReturn {
  isFullscreen: boolean;
  toggleFullscreen: () => void;
  isSupported: boolean;
}

/**
 * Manages browser fullscreen state.
 * Handles iOS Safari gracefully (fullscreen API unavailable).
 */
type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type WebkitElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

export function useFullscreen(): UseFullscreenReturn {
  const isSupported =
    typeof document !== "undefined" &&
    (typeof document.documentElement.requestFullscreen === "function" ||
      typeof (document.documentElement as WebkitElement).webkitRequestFullscreen ===
        "function");

  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    if (!isSupported) return;
    const handler = () => {
      setIsFullscreen(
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
  }, [isSupported]);

  const toggleFullscreen = useCallback(async () => {
    if (!isSupported) return;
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
      console.warn("[useFullscreen] Fullscreen toggle failed:", err);
    }
  }, [isSupported]);

  return { isFullscreen, toggleFullscreen, isSupported };
}
