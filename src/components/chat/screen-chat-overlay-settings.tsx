"use client";

import React from "react";
import { OverlayChatConfig } from "@/types";
import { Sliders, X } from "lucide-react";
import { useModalDialog } from "@/components/ui/use-modal-dialog";

export const OVERLAY_CONFIG_KEY = "addaroom-overlay-config";

export function loadOverlayConfig(fallback: OverlayChatConfig): OverlayChatConfig {
  try {
    const raw = localStorage.getItem(OVERLAY_CONFIG_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<OverlayChatConfig>;
    return {
      enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : fallback.enabled,
      opacity: typeof parsed.opacity === "number" ? Math.min(1, Math.max(0.3, parsed.opacity)) : fallback.opacity,
      // One-time move to mid-right for configs saved before it became
      // the position (bottom-right etc.); enabled/opacity/fade choices
      // are preserved, and later position choices are respected.
      position:
        parsed.midRightMigrated !== true
          ? "mid-right"
          : ["mid-right", "top-left", "top-right", "bottom-left", "bottom-right"].includes(parsed.position ?? "")
            ? (parsed.position as OverlayChatConfig["position"])
            : fallback.position,
      fadeOutSeconds: typeof parsed.fadeOutSeconds === "number" ? Math.min(15, Math.max(3, parsed.fadeOutSeconds)) : fallback.fadeOutSeconds,
      hideOwnMessages: typeof parsed.hideOwnMessages === "boolean" ? parsed.hideOwnMessages : fallback.hideOwnMessages,
      rightSideMigrated: true,
      midRightMigrated: true,
    };
  } catch {
    return fallback;
  }
}

interface ScreenChatOverlaySettingsProps {
  isOpen: boolean;
  onClose: () => void;
  config: OverlayChatConfig;
  onChange: (updates: Partial<OverlayChatConfig>) => void;
}

export function ScreenChatOverlaySettings({
  isOpen,
  onClose,
  config,
  onChange,
}: ScreenChatOverlaySettingsProps) {
  const modal = useModalDialog(isOpen, onClose);
  const handleChange = (updates: Partial<OverlayChatConfig>) => {
    const next = { ...config, ...updates };
    try { localStorage.setItem(OVERLAY_CONFIG_KEY, JSON.stringify(next)); } catch {}
    onChange(updates);
  };
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center safe-area-dialog bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-150" {...modal.backdropProps}>
      <div ref={modal.dialogRef} {...modal.dialogProps} aria-label="Screen chat overlay settings" className="relative w-full max-w-sm max-h-[calc(100dvh-2rem)] overflow-y-auto scrollable-panel rounded-2xl bg-slate-900 border border-slate-800 p-5 shadow-2xl text-slate-100">
        <button
          onClick={onClose}
          aria-label="Close overlay settings"
          className="absolute top-4 right-4 min-w-11 min-h-11 grid place-items-center text-slate-300 hover:text-white rounded-lg hover:bg-slate-800 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2 mb-4">
          <div className="p-2 rounded-xl bg-violet-500/10 text-violet-400 border border-violet-500/20">
            <Sliders className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-bold text-white">Live Screen Chat Overlay</h3>
            <p className="text-xs text-slate-300">Customize how messages float over video. Settings are saved on this device.</p>
          </div>
        </div>

        {/* Enable / Disable */}
        <div className="flex items-center justify-between py-2 border-b border-slate-800 mb-3">
          <label htmlFor="overlay-enabled" className="text-sm font-medium text-slate-200">Enable Overlay</label>
          <label className="relative inline-flex min-h-11 min-w-11 items-center justify-center cursor-pointer">
            <input
              id="overlay-enabled"
              data-autofocus
              type="checkbox"
              checked={config.enabled}
              onChange={(e) => handleChange({ enabled: e.target.checked })}
              className="sr-only peer"
            />
            <div className="w-11 h-6 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-violet-600"></div>
          </label>
        </div>

        {/* Position */}
        <div className="mb-4">
          <span className="block text-xs font-semibold text-slate-300 mb-1.5">
            Overlay Position
          </span>
          <div className="grid grid-cols-2 gap-2 text-xs">
            {(
              [
                ["mid-right", "Mid Right"],
                ["top-left", "Top Left"],
                ["top-right", "Top Right"],
                ["bottom-left", "Bottom Left"],
                ["bottom-right", "Bottom Right"],
              ] as const
            ).map(([pos, label]) => (
              <button
                key={pos}
                type="button"
                aria-pressed={config.position === pos}
                onClick={() => handleChange({ position: pos })}
                className={`min-h-11 py-2 px-3 rounded-xl border text-center font-medium transition-colors ${
                  config.position === pos
                    ? "bg-violet-600/30 border-violet-500 text-violet-200"
                    : "bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Opacity slider */}
        <div className="mb-4">
          <div className="flex justify-between text-xs font-semibold text-slate-300 mb-1.5">
            <label htmlFor="overlay-opacity">Bubble Opacity</label>
            <span className="text-violet-400">{Math.round(config.opacity * 100)}%</span>
          </div>
          <input
            id="overlay-opacity"
            type="range"
            min="0.3"
            max="1.0"
            step="0.05"
            value={config.opacity}
            onChange={(e) => handleChange({ opacity: parseFloat(e.target.value) })}
            className="h-11 w-full cursor-pointer accent-violet-500"
          />
        </div>

        {/* Fade-out duration */}
        <div className="mb-4">
          <div className="flex justify-between text-xs font-semibold text-slate-300 mb-1.5">
            <label htmlFor="overlay-fade">Fade-out Duration</label>
            <span className="text-violet-400">{config.fadeOutSeconds}s</span>
          </div>
          <input
            id="overlay-fade"
            type="range"
            min="3"
            max="15"
            step="1"
            value={config.fadeOutSeconds}
            onChange={(e) => handleChange({ fadeOutSeconds: parseInt(e.target.value, 10) })}
            className="h-11 w-full cursor-pointer accent-violet-500"
          />
        </div>

        {/* Hide own messages */}
        <div className="flex items-center justify-between pt-2 border-t border-slate-800">
          <label htmlFor="overlay-hide-own" className="text-xs font-medium text-slate-200">Hide my own messages</label>
          <input
            id="overlay-hide-own"
            type="checkbox"
            checked={config.hideOwnMessages}
            onChange={(e) => handleChange({ hideOwnMessages: e.target.checked })}
            className="h-6 w-6 shrink-0 rounded bg-slate-950 border-slate-700 text-violet-600 focus:ring-violet-500 cursor-pointer"
          />
        </div>

        <button
          onClick={onClose}
          className="mt-5 min-h-11 w-full py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white font-semibold text-xs transition-colors"
        >
          Done
        </button>
      </div>
    </div>
  );
}

