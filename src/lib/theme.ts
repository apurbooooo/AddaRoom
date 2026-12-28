export type ThemeMode = "dark" | "light";
export const THEME_STORAGE_KEY = "addaroom-theme";

/** Dark is the original design and the default: only an explicit
 *  stored "light" switches existing users away from it. */
export function resolveTheme(stored: string | null): ThemeMode {
  return stored === "light" ? "light" : "dark";
}

export function applyTheme(mode: ThemeMode) {
  const root = document.documentElement;
  root.classList.toggle("light", mode === "light");
  root.classList.toggle("dark", mode === "dark");
  root.dataset.theme = mode;
}

export function currentTheme(): ThemeMode {
  return document.documentElement.classList.contains("light") ? "light" : "dark";
}

export function setTheme(mode: ThemeMode) {
  applyTheme(mode);
  try { localStorage.setItem(THEME_STORAGE_KEY, mode); } catch { /* private mode */ }
  window.dispatchEvent(new CustomEvent("addaroom-theme", { detail: mode }));
}

/** Runs inline in <head> before paint so a stored white mode never
 *  flashes dark (and dark users see exactly what they always saw). */
export const THEME_INIT_SCRIPT = `(function(){try{if(localStorage.getItem("${THEME_STORAGE_KEY}")==="light"){var r=document.documentElement;r.classList.remove("dark");r.classList.add("light");r.dataset.theme="light";}}catch(e){}})();`;
