export interface MenuAnchor { top: number; bottom: number; centerX: number }

/**
 * Place a floating menu fully inside the viewport: above the anchor
 * when there is room, flipped below it when near the top (e.g. first
 * chat message under a mobile sheet header), always clamped with a
 * safe margin so nothing (like the reaction row) is ever cut off.
 */
export function placeMenu(
    anchor: MenuAnchor,
    menuWidth: number,
    menuHeight: number,
    viewportWidth: number,
    viewportHeight: number,
    margin = 12,
    gap = 8,
): { left: number; top: number } {
    const left = Math.max(margin, Math.min(anchor.centerX - menuWidth / 2, viewportWidth - menuWidth - margin));
    const above = anchor.top - menuHeight - gap;
    const below = anchor.bottom + gap;
    const top = above >= margin
        ? above
        : Math.max(margin, Math.min(below, viewportHeight - menuHeight - margin));
    return { left, top };
}
