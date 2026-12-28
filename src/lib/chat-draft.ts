/**
 * Chat draft persistence. The chat panel unmounts when closed (mobile
 * drawer / desktop sidebar are conditional), so component state alone
 * loses an unsent draft and its reply target. Drafts live in
 * sessionStorage keyed by participant id: they survive panel close and
 * page reload within the tab session, never leak to another room's
 * participant, and die with the tab.
 */
export interface ChatDraftReply {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
}

export interface ChatDraft {
  text: string;
  replyTo: ChatDraftReply | null;
}

export const MAX_CHAT_DRAFT_CHARS = 2000;

export function chatDraftKey(participantId: string): string {
  return `addaroom:chat-draft:${participantId}`;
}

export function serializeChatDraft(draft: ChatDraft): string | null {
  if (!draft.text && !draft.replyTo) return null;
  return JSON.stringify({
    text: draft.text.slice(0, MAX_CHAT_DRAFT_CHARS),
    replyTo: draft.replyTo,
  });
}

export function parseChatDraft(raw: string | null): ChatDraft {
  const empty: ChatDraft = { text: "", replyTo: null };
  if (!raw) return empty;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return empty;
    const text =
      typeof parsed.text === "string"
        ? parsed.text.slice(0, MAX_CHAT_DRAFT_CHARS)
        : "";
    const reply = parsed.replyTo as Record<string, unknown> | null;
    const replyTo =
      reply &&
      typeof reply === "object" &&
      typeof reply.id === "string" &&
      typeof reply.senderName === "string" &&
      typeof reply.text === "string"
        ? {
            id: reply.id,
            senderId: typeof reply.senderId === "string" ? reply.senderId : "",
            senderName: reply.senderName,
            text: reply.text,
          }
        : null;
    return { text, replyTo };
  } catch {
    return empty;
  }
}

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function loadChatDraft(
  storage: DraftStorage | null,
  participantId: string,
): ChatDraft {
  if (!storage || !participantId) return { text: "", replyTo: null };
  try {
    return parseChatDraft(storage.getItem(chatDraftKey(participantId)));
  } catch {
    return { text: "", replyTo: null };
  }
}

export function saveChatDraft(
  storage: DraftStorage | null,
  participantId: string,
  draft: ChatDraft,
): void {
  if (!storage || !participantId) return;
  try {
    const serialized = serializeChatDraft(draft);
    if (serialized === null) storage.removeItem(chatDraftKey(participantId));
    else storage.setItem(chatDraftKey(participantId), serialized);
  } catch {
    // Storage full/blocked: the draft simply stays in component state.
  }
}
