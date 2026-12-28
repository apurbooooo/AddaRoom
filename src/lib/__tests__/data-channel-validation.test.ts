import { describe, expect, it } from "vitest";
import { MAX_CHAT_MESSAGE_CHARS, validateDataPacket } from "@/hooks/use-room-data-channel";

const now = Date.now();

describe("validateDataPacket", () => {
  it("accepts a well-formed chat packet and strips unknown fields", () => {
    const packet = validateDataPacket({
      type: "chat",
      id: "msg_1",
      senderId: "part_1",
      senderName: "Rahim",
      avatar: "astro-cat",
      text: "hello",
      timestamp: now,
      deliveryStatus: "sent",
      injected: true,
    });
    expect(packet).toEqual({
      type: "chat",
      id: "msg_1",
      senderId: "part_1",
      senderName: "Rahim",
      avatar: "astro-cat",
      text: "hello",
      timestamp: now,
    });
  });

  it("rejects non-string chat text that would crash receivers", () => {
    expect(
      validateDataPacket({
        type: "chat",
        id: "msg_1",
        senderId: "part_1",
        senderName: "Rahim",
        avatar: "astro-cat",
        text: { toString: "boom" },
        timestamp: now,
      }),
    ).toBeNull();
  });

  it("caps chat text at 2000 characters", () => {
    const base = {
      type: "chat",
      id: "msg_1",
      senderId: "part_1",
      senderName: "Rahim",
      avatar: "astro-cat",
      timestamp: now,
    };
    expect(validateDataPacket({ ...base, text: "x".repeat(MAX_CHAT_MESSAGE_CHARS) })).not.toBeNull();
    expect(validateDataPacket({ ...base, text: "x".repeat(MAX_CHAT_MESSAGE_CHARS + 1) })).toBeNull();
    expect(validateDataPacket({ ...base, text: "" })).toBeNull();
  });

  it("rejects stale/future timestamps and oversize names", () => {
    const base = {
      type: "reaction",
      id: "rx_1",
      senderId: "part_1",
      senderName: "Rahim",
      emoji: "🔥",
      timestamp: now,
    };
    expect(validateDataPacket(base)).not.toBeNull();
    expect(validateDataPacket({ ...base, timestamp: now - 48 * 60 * 60 * 1000 })).toBeNull();
    expect(validateDataPacket({ ...base, timestamp: now + 60 * 60 * 1000 })).toBeNull();
    expect(validateDataPacket({ ...base, senderName: "x".repeat(200) })).toBeNull();
    expect(validateDataPacket({ ...base, emoji: "x".repeat(100) })).toBeNull();
  });

  it("validates message_reaction packets", () => {
    const base = { type: "message_reaction", id: "mr1", senderId: "p1", senderName: "A", messageId: "m1", emoji: "❤️", timestamp: Date.now() };
    expect(validateDataPacket(base)).not.toBeNull();
    expect(validateDataPacket({ ...base, emoji: null })).not.toBeNull();
    expect(validateDataPacket({ ...base, emoji: "💣" })).toBeNull();
    expect(validateDataPacket({ ...base, messageId: "" })).toBeNull();
  });

  it("validates typing and hand-raise booleans", () => {
    expect(
      validateDataPacket({ type: "typing", senderId: "p1", senderName: "A", isTyping: true }),
    ).not.toBeNull();
    expect(
      validateDataPacket({ type: "typing", senderId: "p1", senderName: "A", isTyping: "yes" }),
    ).toBeNull();
    expect(
      validateDataPacket({ type: "hand_raise", senderId: "p1", senderName: "A", isRaised: 1 }),
    ).toBeNull();
  });

  it("validates host commands including new broadcast actions", () => {
    expect(
      validateDataPacket({
        type: "host_command",
        action: "title_changed",
        payload: { title: "New title" },
      }),
    ).not.toBeNull();
    expect(
      validateDataPacket({
        type: "host_command",
        action: "password_state",
        payload: { hasPassword: true },
      }),
    ).not.toBeNull();
    expect(
      validateDataPacket({
        type: "host_command",
        action: "host_transferred",
        targetParticipantId: "part_2",
        payload: { newHostId: "part_2" },
      }),
    ).not.toBeNull();
    expect(validateDataPacket({ type: "host_command", action: "nuke" })).toBeNull();
    expect(
      validateDataPacket({
        type: "host_command",
        action: "lock_state",
        payload: { locked: "yes" },
      }),
    ).toBeNull();
  });

  it("rejects unknown packet types and non-objects", () => {
    expect(validateDataPacket({ type: "network_telemetry" })).toBeNull();
    expect(validateDataPacket(null)).toBeNull();
    expect(validateDataPacket("chat")).toBeNull();
    expect(validateDataPacket([{ type: "chat" }])).toBeNull();
  });
});

describe("zoom_presence packet validation", () => {
  const valid = { type: "zoom_presence", senderId: "p1", senderName: "Rahim", isZoomed: true, scale: 2 };
  it("accepts a well-formed zoom packet and strips unknown fields", () => {
    expect(validateDataPacket({ ...valid, injected: "x" })).toEqual(valid);
  });
  it("rejects out-of-range scale and non-boolean state", () => {
    expect(validateDataPacket({ ...valid, scale: 99 })).toBeNull();
    expect(validateDataPacket({ ...valid, scale: 0.5 })).toBeNull();
    expect(validateDataPacket({ ...valid, scale: Number.NaN })).toBeNull();
    expect(validateDataPacket({ ...valid, isZoomed: "yes" })).toBeNull();
    expect(validateDataPacket({ ...valid, senderId: "" })).toBeNull();
  });
});
