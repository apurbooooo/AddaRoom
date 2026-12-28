"use client";

import React, { useEffect, useState } from "react";
import { ChatMessagePacket, OverlayChatConfig } from "@/types";
import { AvatarPortrait } from "@/components/avatar/avatar-portrait";

interface ScreenChatOverlayProps {
  messages: ChatMessagePacket[];
  currentParticipantId: string;
  config: OverlayChatConfig;
}

const MAX_VISIBLE = 5;
const EXIT_FADE_MS = 700;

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
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [config.enabled]);

  if (!config.enabled) return null;

  const maxAgeMs = config.fadeOutSeconds * 1000;

  const visibleMessages = messages
    .filter((m) => {
      if (config.hideOwnMessages && m.senderId === currentParticipantId) return false;
      return now - m.timestamp < maxAgeMs;
    })
    .slice(-MAX_VISIBLE);

  if (visibleMessages.length === 0) return null;

  const onRight = config.position.endsWith("right");
  // Bottom positions reserve extra space (pb-14) so the stack ends above
  // the participant name pill / stage chrome instead of covering it; top
  // positions clear the tile header row.
  const positionClasses = {
    // Vertically centered on the right edge (the default): messages
    // stack around the middle of the stage, clear of the header row
    // above and the name pill / toolbar below.
    "mid-right": "justify-center items-end py-16",
    "bottom-left": "justify-end items-start pt-6 pb-14",
    "bottom-right": "justify-end items-end pt-6 pb-14",
    "top-left": "justify-start items-start pt-16 pb-6",
    "top-right": "justify-start items-end pt-16 pb-6",
  }[config.position];

  return (
    <div
      className={`pointer-events-none absolute inset-0 z-30 flex flex-col ${positionClasses} overflow-hidden`}
      style={{
        paddingLeft: "max(1rem, env(safe-area-inset-left, 0px))",
        paddingRight: "max(1rem, env(safe-area-inset-right, 0px))",
      }}
      aria-hidden="true"
    >
      <div
        className={`flex w-full max-w-[min(27rem,88vw)] flex-col gap-3 ${
          onRight ? "items-end" : "items-start"
        }`}
      >
        {visibleMessages.map((msg) => {
          const isMe = msg.senderId === currentParticipantId;
          const remainingMs = maxAgeMs - (now - msg.timestamp);
          const exitFade =
            remainingMs < EXIT_FADE_MS ? Math.max(0, remainingMs / EXIT_FADE_MS) : 1;
          return (
            <div
              key={msg.id}
              className={`flex max-w-full items-start gap-2.5 transition-opacity duration-300 ${
                onRight
                  ? "flex-row-reverse animate-in slide-in-from-right-5 fade-in duration-300"
                  : "animate-in slide-in-from-left-2 fade-in duration-300"
              }`}
              style={{ opacity: config.opacity * exitFade }}
            >
              <AvatarPortrait
                avatarId={msg.avatar || msg.senderId}
                size={42}
                className="shrink-0 border border-white/20 shadow-md"
              />
              <div
                className={`flex min-w-0 flex-col px-4 py-2.5 rounded-2xl backdrop-blur-md shadow-lg border ${
                  onRight ? "rounded-tr-md" : "rounded-tl-md"
                } ${
                  isMe
                    ? "bg-brand/15 border-brand/30 text-white"
                    : "bg-black/85 border-white/15 text-gray-100"
                }`}
              >
                <span className="font-bold text-[13px] tracking-wide text-brand">
                  {msg.senderName}
                </span>
                <span className="text-[15px] sm:text-base break-words [overflow-wrap:anywhere] leading-relaxed select-none line-clamp-4">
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
