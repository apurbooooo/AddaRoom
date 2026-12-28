"use client";

import React, { memo, useEffect, useState } from "react";
import { ChatMessagePacket, OverlayChatConfig } from "@/types";
import { AvatarPortrait } from "@/components/avatar/avatar-portrait";

interface ScreenChatOverlayProps {
  messages: ChatMessagePacket[];
  currentParticipantId: string;
  config: OverlayChatConfig;
}

const MAX_VISIBLE = 5;
const EXIT_FADE_MS = 700;

interface OverlayMessageProps {
  msg: ChatMessagePacket;
  isMe: boolean;
  onRight: boolean;
  opacity: number;
  maxAgeMs: number;
}

/**
 * One overlay bubble. Fade-in and fade-out are pure CSS animations
 * (opacity + translate3d, compositor-driven) on nested elements, so
 * there is no per-frame JS or layout work and nothing to jank:
 * - inner element animates in once on mount;
 * - outer element animates out with a delay that lands it exactly at
 *   the message's expiry, then the parent's tick unmounts it.
 * Delays are anchored to the mount time (stable across re-renders, so
 * animations never restart); a message that is already old when it
 * mounts gets negative delays and joins mid-animation.
 */
const OverlayMessage = memo(function OverlayMessage({
  msg,
  isMe,
  onRight,
  opacity,
  maxAgeMs,
}: OverlayMessageProps) {
  const [mountedAt] = useState(() => Date.now());
  const enterDelayMs = msg.timestamp - mountedAt;
  const exitDelayMs = msg.timestamp + maxAgeMs - EXIT_FADE_MS - mountedAt;

  return (
    <div
      className="overlay-msg-out max-w-full"
      style={
        {
          animationDelay: `${exitDelayMs}ms`,
          "--overlay-opacity": opacity,
          "--overlay-exit-x": onRight ? "0.75rem" : "-0.75rem",
        } as React.CSSProperties
      }
    >
      <div
        className={`overlay-msg-in flex max-w-full items-start gap-2.5 ${
          onRight ? "flex-row-reverse" : ""
        }`}
        style={
          {
            animationDelay: `${enterDelayMs}ms`,
            "--overlay-enter-x": onRight ? "1.25rem" : "-1.25rem",
          } as React.CSSProperties
        }
      >
        <AvatarPortrait
          avatarId={msg.avatar || msg.senderId}
          size={42}
          className="shrink-0 border border-white/20 shadow-md"
        />
        {/* No backdrop-blur: a static blur under an animating opacity
            forces a repaint every frame on mobile GPUs. The bubble
            backgrounds are already near-opaque, so the look is the same. */}
        <div
          className={`flex min-w-0 flex-col px-4 py-2.5 rounded-2xl shadow-lg border ${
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
    </div>
  );
});

export function ScreenChatOverlay({
  messages,
  currentParticipantId,
  config,
}: ScreenChatOverlayProps) {
  // Own ticking clock so expired messages unmount on schedule even when
  // the parent does not re-render. The fade itself is CSS, not this tick.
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
        {visibleMessages.map((msg) => (
          <OverlayMessage
            key={msg.id}
            msg={msg}
            isMe={msg.senderId === currentParticipantId}
            onRight={onRight}
            opacity={config.opacity}
            maxAgeMs={maxAgeMs}
          />
        ))}
      </div>
    </div>
  );
}
