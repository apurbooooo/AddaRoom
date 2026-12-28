/**
 * Pure stacking/autofocus decisions for useModalDialog, split out so the
 * stacking rules are unit-testable without a DOM.
 *
 * Only the topmost open dialog may handle Escape/Tab. Without this, a
 * dialog opened above another (QR scanner over the join-code modal)
 * left focus trapped in the layer below and Escape closed the wrong
 * dialog.
 */
export function pushModal(stack: string[], id: string): string[] {
  return stack.includes(id) ? stack : [...stack, id];
}

export function removeModal(stack: string[], id: string): string[] {
  return stack.filter((entry) => entry !== id);
}

export function isTopModal(stack: string[], id: string): boolean {
  return stack.length > 0 && stack[stack.length - 1] === id;
}

/**
 * `data-autofocus="desktop"` marks fields that should only grab focus
 * with a fine pointer. On touch devices focusing a (read-only) input
 * pops the software keyboard over the dialog content — e.g. the invite
 * link field covering the QR code.
 */
export function shouldUseAutofocus(
  autofocusValue: string | null,
  coarsePointer: boolean,
): boolean {
  if (autofocusValue === null) return false;
  if (autofocusValue === "desktop" && coarsePointer) return false;
  return true;
}
