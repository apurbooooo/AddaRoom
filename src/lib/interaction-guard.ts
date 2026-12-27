// Desktop inspect deterrents. NOTE: this is only a deterrent — anyone
// can still open devtools from the browser menu or view source other
// ways. It stops casual right-click / shortcut inspection only.

export interface ShortcutEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

/** F12, Ctrl/Cmd+Shift+I/J/C (devtools), Ctrl/Cmd+U (view source). */
export function isBlockedInspectShortcut(event: ShortcutEventLike): boolean {
  const key = event.key.toLowerCase();
  if (key === "f12") return true;
  const mod = Boolean(event.ctrlKey || event.metaKey);
  if (!mod) return false;
  if (event.shiftKey && (key === "i" || key === "j" || key === "c")) return true;
  if (!event.shiftKey && !event.altKey && key === "u") return true;
  return false;
}
