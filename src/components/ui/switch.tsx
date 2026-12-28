"use client";

import { Check, Loader2, X } from "lucide-react";

/**
 * Shared animated toggle switch (neon cyan→violet track when on).
 * Presentational only: callers own the state and the click handler,
 * so swapping a pill/checkbox for this never changes behavior.
 */
export function ToggleSwitch({
  checked,
  onToggle,
  label,
  title,
  disabled = false,
  state = "default",
  size = "md",
}: {
  checked: boolean;
  onToggle: () => void;
  /** Accessible name, e.g. "Krisp AI Cancellation". */
  label: string;
  title?: string;
  disabled?: boolean;
  /** loading = pulsing knob + spinner; error = red-tinted track. */
  state?: "default" | "loading" | "error";
  size?: "sm" | "md";
}) {
  const track =
    state === "error"
      ? "bg-rose-500/25 border-rose-400/50"
      : checked
        ? "bg-gradient-to-r from-cyan-400 to-violet-500 border-transparent shadow-[0_0_14px_rgba(39,223,255,0.35)]"
        : "bg-white/[0.08] border-white/15 hover:bg-white/[0.13]";
  const dims =
    size === "sm"
      ? { track: "h-6 w-11", knob: "h-[18px] w-[18px]", shift: "translate-x-5", icon: "h-3 w-3" }
      : { track: "h-7 w-[52px]", knob: "h-[22px] w-[22px]", shift: "translate-x-6", icon: "h-3.5 w-3.5" };
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title}
      disabled={disabled}
      onClick={onToggle}
      className={`grid min-h-11 min-w-11 shrink-0 place-items-center rounded-full transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-black ${
        disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer active:scale-95"
      }`}
    >
      <span aria-hidden className={`relative block rounded-full border transition-all duration-300 ${dims.track} ${track}`}>
      <span
        aria-hidden
        className={`absolute left-[2px] top-1/2 grid -translate-y-1/2 place-items-center rounded-full shadow-md transition-all duration-300 ${dims.knob} ${
          checked ? dims.shift : "translate-x-0"
        } ${
          state === "error"
            ? "bg-rose-300 text-rose-950"
            : checked
              ? "bg-white text-cyan-700"
              : "bg-zinc-400 text-zinc-800"
        } ${state === "loading" ? "animate-pulse" : ""}`}
      >
        {state === "loading" ? (
          <Loader2 className={`${dims.icon} animate-spin`} />
        ) : state === "error" ? (
          <X className={dims.icon} strokeWidth={3} />
        ) : checked ? (
          <Check className={dims.icon} strokeWidth={3} />
        ) : (
          <X className={dims.icon} strokeWidth={3} />
        )}
      </span>
      </span>
    </button>
  );
}
