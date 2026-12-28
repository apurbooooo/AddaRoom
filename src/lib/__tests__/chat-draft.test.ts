import { describe, expect, it } from "vitest";
import {
  chatDraftKey,
  loadChatDraft,
  parseChatDraft,
  saveChatDraft,
  serializeChatDraft,
} from "@/lib/chat-draft";

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe("chat draft persistence", () => {
  it("round-trips text and reply target per participant", () => {
    const storage = fakeStorage();
    const draft = {
      text: "half-typed thought",
      replyTo: { id: "m1", senderId: "p2", senderName: "Nadia", text: "hi" },
    };
    saveChatDraft(storage, "p1", draft);
    expect(loadChatDraft(storage, "p1")).toEqual(draft);
    // A different participant (another room) sees no draft.
    expect(loadChatDraft(storage, "p2")).toEqual({ text: "", replyTo: null });
    expect(storage.map.has(chatDraftKey("p1"))).toBe(true);
  });

  it("clearing the draft removes the stored entry (e.g. after send)", () => {
    const storage = fakeStorage();
    saveChatDraft(storage, "p1", { text: "x", replyTo: null });
    saveChatDraft(storage, "p1", { text: "", replyTo: null });
    expect(storage.map.size).toBe(0);
    expect(serializeChatDraft({ text: "", replyTo: null })).toBeNull();
  });

  it("keeps a reply-only draft", () => {
    const storage = fakeStorage();
    saveChatDraft(storage, "p1", {
      text: "",
      replyTo: { id: "m1", senderId: "p2", senderName: "Nadia", text: "hi" },
    });
    expect(loadChatDraft(storage, "p1").replyTo?.id).toBe("m1");
  });

  it("tolerates corrupt or partial stored values", () => {
    expect(parseChatDraft("not json")).toEqual({ text: "", replyTo: null });
    expect(parseChatDraft(null)).toEqual({ text: "", replyTo: null });
    expect(parseChatDraft(JSON.stringify({ text: 42, replyTo: { id: 1 } }))).toEqual({
      text: "",
      replyTo: null,
    });
  });

  it("caps restored text at the message limit", () => {
    const parsed = parseChatDraft(JSON.stringify({ text: "a".repeat(5000) }));
    expect(parsed.text).toHaveLength(2000);
  });
});
