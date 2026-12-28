"use client";

import { Check, Clapperboard, Gauge, Leaf, Monitor, Sparkles, Wand2 } from "lucide-react";
import { SHARE_QUALITY_OPTIONS } from "@/lib/media-constraints";
import type { ScreenShareQualityMode } from "@/types";

const ICONS: Record<ScreenShareQualityMode, typeof Monitor> = {
  high60: Sparkles,
  movie: Clapperboard,
  high: Monitor,
  balanced: Gauge,
  saver: Leaf,
  auto: Wand2,
};

/**
 * Card-list quality picker shared by the control-bar popover, the stage,
 * and the mobile more-sheet. Radio semantics; arrow keys move selection
 * via native button focus + Enter/Space, roving handled by the browser.
 */
export function ShareQualityPicker({
  qualityMode,
  onChangeQualityMode,
  isSharing = false,
}: {
  qualityMode: ScreenShareQualityMode;
  onChangeQualityMode: (mode: ScreenShareQualityMode) => void;
  isSharing?: boolean;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between px-1 pb-2">
        <p className="text-[11px] font-bold uppercase tracking-wider text-gray-300">
          Share quality
        </p>
        <p className="text-[10px] text-gray-400">1080p60 by default</p>
      </div>
      <div role="radiogroup" aria-label="Screen share quality" className="space-y-1.5">
        {SHARE_QUALITY_OPTIONS.map((option) => {
          const selected = qualityMode === option.mode;
          const Icon = ICONS[option.mode];
          return (
            <button
              key={option.mode}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChangeQualityMode(option.mode)}
              className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                selected
                  ? "border-brand bg-brand/10 shadow-[0_0_0_1px_var(--brand,transparent)]"
                  : "border-[#2a2a2a] bg-black/40 hover:border-[#3a3a3a] hover:bg-[#1a1a1a]"
              }`}
            >
              <span
                className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg ${
                  selected ? "bg-brand text-black" : "bg-[#1a1a1a] text-gray-300"
                }`}
              >
                <Icon className="h-[18px] w-[18px]" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  <span className={`text-[13px] font-semibold ${selected ? "text-white" : "text-gray-100"}`}>
                    {option.name}
                  </span>
                  <span className="text-[11px] font-medium text-brand">{option.spec}</span>
                  {option.badge && (
                    <span className="rounded-full border border-brand/40 bg-brand/10 px-1.5 py-px text-[9px] font-bold uppercase tracking-wide text-brand">
                      {option.badge}
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block text-[11px] leading-snug text-gray-400">
                  {option.useCase} · {option.upload}
                </span>
              </span>
              <span
                className={`flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full border ${
                  selected ? "border-brand bg-brand text-black" : "border-[#3a3a3a] text-transparent"
                }`}
                aria-hidden
              >
                <Check className="h-3 w-3" strokeWidth={3.5} />
              </span>
            </button>
          );
        })}
      </div>
      <div className="mt-2 rounded-xl border border-brand/30 bg-brand/5 px-3 py-2 text-[11px] leading-relaxed text-gray-300">
        <p className="font-semibold text-white">🎧 Crystal-clear share sound</p>
        <p>Everything you hear (A–Z): use <b>Chrome/Edge/Brave</b>, share <b>Entire screen</b> and tick <b>“Also share system audio”</b> — friends hear your whole PC sound exactly as you do.</p>
        <p>Tab share sends <b>only that tab's</b> sound (tick “Share tab audio”).</p>
        <p>Your own room voice is auto-excluded so there's no echo — everything else goes through.</p>
        <p>Movie file (VLC/MKV): use the <b>🎬 Movie stream</b> — Discord-grade stereo, no browser limits.</p>
        <p className="text-amber-200">Firefox cannot capture system audio at all — friends would only hear your mic picking up speakers. Use Chrome/Edge/Brave for sharing.</p>
      </div>
      <p className="px-1 pt-2 text-[11px] leading-relaxed text-gray-400">
        {qualityMode === "movie"
          ? "Share the VLC window or the movie tab, and enable audio in the browser picker so everyone hears the film."
          : isSharing
            ? "You're sharing now — a new quality applies when you restart the share."
            : "Friends on slower connections automatically get a lighter layer."}
      </p>
    </div>
  );
}
