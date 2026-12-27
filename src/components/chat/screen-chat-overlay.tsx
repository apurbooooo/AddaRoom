"use client";

import React, { useEffect, useState } from "react";
import { ChatMessagePacket, OverlayChatConfig } from "@/types";
import { AvatarPortrait } from "@/components/avatar/avatar-portrait";

interface ScreenChatOverlayProps {
  messages: ChatMessagePacket[];
  currentParticipantId: string;
  config: OverlayChatConfig;
}

export function ScreenChatOverlay({
  messages,
  currentParticipantId,
  config,
}: ScreenChatOverlayProps) {
  // Own ticking clock so messages fade out on schedule even when the parent
  // does not re-render.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!config.enabled) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [config.enabled]);

  if (!config.enabled) return null;

  const maxAgeMs = config.fadeOutSeconds * 1000;

  const visibleMessages = messages
    .filter((m) => {
      if (config.hideOwnMessages && m.senderId === currentParticipantId) return false;
      return now - m.timestamp < maxAgeMs;
    })
    .slice(-6);

  if (visibleMessages.length === 0) return null;

  // Position alignment classes
  // Bottom positions reserve extra space (pb-14) so stacked captions end
  // above the participant name pill (bottom-2.5, ~28px tall) instead of
  // covering it; top positions clear the tile header row.
  const positionClasses = {
    "bottom-left": "justify-end items-start pt-6 pb-14",
    "bottom-right": "justify-end items-end pt-6 pb-14",
    "top-left": "justify-start items-start pt-16 pb-6",
    "top-right": "justify-start items-end pt-16 pb-6",
  }[config.position];

  return (
    <div
      className={`pointer-events-none absolute inset-0 z-30 flex flex-col ${positionClasses} overflow-hidden`} style={{ paddingLeft: "max(1.5rem, env(safe-area-inset-left, 0px))", paddingRight: "max(1.5rem, env(safe-area-inset-right, 0px))" }} aria-hidden="true"
    >
      <div className="flex flex-col gap-2 max-w-sm w-full">
        {visibleMessages.map((msg) => {
          const isMe = msg.senderId === currentParticipantId;
          return (
            <div
              key={msg.id}
              className="flex items-start gap-2 animate-in slide-in-from-bottom-2 fade-in duration-200"
              style={{ opacity: config.opacity }}
            >
              <AvatarPortrait
                avatarId={msg.avatar || msg.senderId}
                size={28}
                className="border border-white/20 shadow-md"
              />
              <div
                className={`flex flex-col px-3 py-1.5 rounded-2xl backdrop-blur-md shadow-lg border text-xs ${
                  isMe
                    ? "bg-brand/15 border-brand/30 text-white"
                    : "bg-black/85 border-white/15 text-gray-100"
                }`}
              >
                <span className="font-bold text-[10px] tracking-wide text-brand">
                  {msg.senderName}
                </span>
                <span className="text-xs break-words [overflow-wrap:anywhere] leading-relaxed select-none">
                  {msg.text}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

