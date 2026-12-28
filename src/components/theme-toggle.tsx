"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { currentTheme, setTheme, type ThemeMode } from "@/lib/theme";

/** White/Dark switch. Icon shows the mode you switch TO. */
export function ThemeToggle({ className = "" }: { className?: string }) {
  const [mode, setMode] = useState<ThemeMode>("dark");

  useEffect(() => {
    setMode(currentTheme());
    const onChange = (e: Event) => setMode((e as CustomEvent<ThemeMode>).detail);
    const onStorage = () => setMode(currentTheme());
    window.addEventListener("addaroom-theme", onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("addaroom-theme", onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const next: ThemeMode = mode === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      onClick={() => setTheme(next)}
      className={`grid min-h-10 min-w-10 place-items-center rounded-xl border border-[#2a2a2a] bg-[#111] text-gray-300 transition-colors hover:bg-[#1a1a1a] ${className}`}
      aria-label={next === "light" ? "Switch to white mode" : "Switch to dark mode"}
      title={next === "light" ? "White mode" : "Dark mode"}
    >
      {next === "light" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}
