"use client";

import { useEffect, useId, useRef } from "react";
import {
  isTopModal,
  pushModal,
  removeModal,
  shouldUseAutofocus,
} from "@/lib/modal-dialog";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Stack of currently-open dialogs, oldest first. Only the topmost
 * dialog traps Tab / handles Escape, so a dialog opened above another
 * (QR scanner over the join-code modal, a confirm inside host
 * controls) owns the keyboard until it closes.
 */
let modalStack: string[] = [];

/** True while any modal dialog is open (popovers must not steal Escape). */
export function hasOpenModal(): boolean {
  return modalStack.length > 0;
}

export interface ModalDialogOptions {
  /**
   * Called on Escape before closing. Return true when the dialog
   * consumed the key itself (e.g. cancelling an inline confirm step
   * instead of closing the whole dialog).
   */
  onEscape?: () => boolean;
}

/**
 * Minimal modal behaviour shared by all dialogs: initial focus, focus
 * return on close, Escape to close, Tab cycling inside the dialog, and
 * backdrop-click close. Attach `dialogRef` + `dialogProps` to the panel
 * and `backdropProps` to the overlay element.
 *
 * Initial focus goes to `[data-autofocus]` (mark the safe action, e.g.
 * Cancel, in destructive confirms), else the first focusable element,
 * else the panel. `data-autofocus="desktop"` skips autofocus on coarse
 * pointers so the software keyboard does not cover the dialog.
 */
export function useModalDialog(
  isOpen: boolean,
  onClose: () => void,
  options?: ModalDialogOptions,
) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onEscapeRef = useRef(options?.onEscape);
  onEscapeRef.current = options?.onEscape;
  const modalId = useId();

  useEffect(() => {
    if (!isOpen) return;
    modalStack = pushModal(modalStack, modalId);
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = dialogRef.current;
    const coarsePointer = window.matchMedia("(pointer: coarse)").matches;
    const autofocusEl = panel?.querySelector<HTMLElement>("[data-autofocus]");
    const initial =
      autofocusEl &&
      shouldUseAutofocus(autofocusEl.getAttribute("data-autofocus"), coarsePointer)
        ? autofocusEl
        : autofocusEl && coarsePointer
          ? // Desktop-only autofocus on touch: focus the panel itself so
            // Tab/Escape still work without popping the keyboard.
            panel
          : (panel?.querySelector<HTMLElement>(FOCUSABLE) ?? panel);
    initial?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      // A dialog above this one owns the keyboard.
      if (!isTopModal(modalStack, modalId)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!onEscapeRef.current?.()) onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !panel) return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.getClientRects().length > 0 && !el.closest("[inert]"),
      );
      if (focusable.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!panel.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      modalStack = removeModal(modalStack, modalId);
      document.removeEventListener("keydown", onKeyDown, true);
      // Only restore focus when this dialog was on top; if another
      // dialog is still open above the element we would focus, its
      // trap pulls focus back on the next Tab anyway, but restoring
      // into a covered layer is what stranded focus before.
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus?.();
      }
    };
  }, [isOpen, modalId]);

  return {
    dialogRef,
    dialogProps: {
      role: "dialog" as const,
      "aria-modal": true as const,
      tabIndex: -1,
    },
    backdropProps: {
      onMouseDown: (event: React.MouseEvent) => {
        if (event.currentTarget === event.target) onCloseRef.current();
      },
    },
  };
}
