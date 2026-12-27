"use client";

import { useEffect } from "react";
import { isBlockedInspectShortcut } from "@/lib/interaction-guard";

/**
 * Global interaction rules:
 * - Mobile: no page zoom anywhere (viewport + touch-action handle most;
 *   iOS gesture events and double-tap are blocked here). Pinch zoom on
 *   the shared-screen stage is handled by the stage's own pointer
 *   handlers (touch-action:none there), so it keeps working.
 * - Desktop (fine pointer): right-click menu and inspect shortcuts are
 *   blocked as a deterrent only — devtools remain reachable via the
 *   browser menu. Chat messages provide their own copy menu/button.
 * - Ctrl/Cmd+wheel page zoom is blocked outside the zoomable stage.
 */
export function InteractionGuard() {
  useEffect(() => {
    const finePointer = () => window.matchMedia("(pointer: fine)").matches;

    const onContextMenu = (event: MouseEvent) => {
      if (finePointer()) event.preventDefault();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (finePointer() && isBlockedInspectShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    // iOS Safari pinch-zoom gesture events (page level). The stage
    // zooms via pointer events, so preventing these never breaks it.
    const onGesture = (event: Event) => event.preventDefault();
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-zoom-stage]")) return; // stage zooms itself
      event.preventDefault();
    };
    // Double-tap zoom fallback for older mobile browsers.
    let lastTouchEnd = 0;
    const onTouchEnd = (event: TouchEvent) => {
      const now = Date.now();
      const target = event.target as HTMLElement | null;
      if (now - lastTouchEnd <= 300 && !target?.closest("[data-zoom-stage], input, textarea, select, a, button")) {
        event.preventDefault();
      }
      lastTouchEnd = now;
    };

    document.addEventListener("contextmenu", onContextMenu);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("gesturestart", onGesture);
    document.addEventListener("gesturechange", onGesture);
    document.addEventListener("gestureend", onGesture);
    document.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("touchend", onTouchEnd, { passive: false });
    return () => {
      document.removeEventListener("contextmenu", onContextMenu);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("gesturestart", onGesture);
      document.removeEventListener("gesturechange", onGesture);
      document.removeEventListener("gestureend", onGesture);
      document.removeEventListener("wheel", onWheel);
      document.removeEventListener("touchend", onTouchEnd);
    };
  }, []);

  return null;
}
