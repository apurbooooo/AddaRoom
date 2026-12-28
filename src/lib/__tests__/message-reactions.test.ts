import { describe, expect, it } from "vitest";
import { applyMessageReaction } from "@/hooks/use-room-data-channel";

describe("applyMessageReaction (own reaction renders immediately)", () => {
  it("adds own reaction to an empty map", () => {
    const next = applyMessageReaction(new Map(), "msg_1", "me", "❤️");
    expect(next.get("msg_1")?.get("me")).toBe("❤️");
  });

  it("toggles off when emoji is null and drops the empty message entry", () => {
    const withReaction = applyMessageReaction(new Map(), "msg_1", "me", "🔥");
    const next = applyMessageReaction(withReaction, "msg_1", "me", null);
    expect(next.has("msg_1")).toBe(false);
  });

  it("switches emoji instead of stacking", () => {
    const first = applyMessageReaction(new Map(), "msg_1", "me", "❤️");
    const next = applyMessageReaction(first, "msg_1", "me", "🔥");
    expect(next.get("msg_1")?.size).toBe(1);
    expect(next.get("msg_1")?.get("me")).toBe("🔥");
  });

  it("preserves other people's reactions and does not mutate prev", () => {
    const prev = applyMessageReaction(new Map(), "msg_1", "friend", "👍");
    const next = applyMessageReaction(prev, "msg_1", "me", "❤️");
    expect(next.get("msg_1")?.get("friend")).toBe("👍");
    expect(next.get("msg_1")?.get("me")).toBe("❤️");
    expect(prev.get("msg_1")?.has("me")).toBe(false);
  });
});
