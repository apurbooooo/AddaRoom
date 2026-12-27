export interface PopoverAnchorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
}

export interface PopoverPosition {
  /** Fixed-position left offset in px, clamped inside the viewport. */
  left: number;
  /** Fixed-position bottom offset in px (popover sits above the anchor). */
  bottom: number;
  /** Tallest the popover may grow before it must scroll internally. */
  maxHeight: number;
  /** Width to render at, never wider than the viewport minus margins. */
  width: number;
}

export interface PopoverPositionOptions {
  align?: "start" | "center";
  /** Gap between the anchor's top edge and the popover, in px. */
  gap?: number;
  /** Minimum distance from every viewport edge, in px. */
  margin?: number;
}

/**
 * Position a popover above its anchor button using fixed positioning.
 *
 * Rendered through a portal to document.body, so no ancestor's overflow
 * (e.g. the control bar's overflow-x-auto, which also clips vertically)
 * can cut it off. Pure so the clamping can be unit-tested.
 */
export function computePopoverPosition(
  anchor: PopoverAnchorRect,
  desiredWidth: number,
  viewportWidth: number,
  viewportHeight: number,
  options: PopoverPositionOptions = {},
): PopoverPosition {
  const gap = options.gap ?? 8;
  const margin = options.margin ?? 8;
  const align = options.align ?? "start";

  const width = Math.max(0, Math.min(desiredWidth, viewportWidth - margin * 2));
  const unclampedLeft =
    align === "center"
      ? anchor.left + anchor.width / 2 - width / 2
      : anchor.left;
  const maxLeft = Math.max(margin, viewportWidth - margin - width);
  const left = Math.min(Math.max(unclampedLeft, margin), maxLeft);

  const bottom = Math.max(margin, viewportHeight - anchor.top + gap);
  const maxHeight = Math.max(0, anchor.top - gap - margin);

  return { left, bottom, maxHeight, width };
}
