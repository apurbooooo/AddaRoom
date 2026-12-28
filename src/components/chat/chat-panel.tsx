"use client";

import { ChatMessagePacket } from "@/types";
import { Check, Copy, CornerDownRight, MessageSquare, Reply, Send, Share2, Smile, X } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { AvatarPortrait } from "@/components/avatar/avatar-portrait";
import { loadChatDraft, saveChatDraft } from "@/lib/chat-draft";
import { createPortal } from "react-dom";
import { placeMenu, type MenuAnchor } from "@/lib/menu-placement";
import { soundManager } from "@/lib/sound-effects";

export const MAX_CHAT_MESSAGE_CHARS = 2000;
const MAX_RENDERED_MESSAGES = 300;

/** Render text with https:// links only; everything else stays plain text. */
function renderMessageText(text: string): React.ReactNode[] {
    const parts = text.split(/(https:\/\/[^\s]+)/g);
    return parts.map((part, index) => {
        if (!part.startsWith("https://")) return <React.Fragment key={index}>{part}</React.Fragment>;
        const trailing = part.match(/[).,!?;:'"]+$/)?.[0] ?? "";
        const url = trailing ? part.slice(0, -trailing.length) : part;
        let valid = false;
        try { valid = new URL(url).protocol === "https:"; } catch { valid = false; }
        if (!valid) return <React.Fragment key={index}>{part}</React.Fragment>;
        return (
            <React.Fragment key={index}>
                <a href={url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 break-all">{url}</a>
                {trailing}
            </React.Fragment>
        );
    });
}

interface ChatPanelProps {
    isOpen: boolean;
    onClose: () => void;
    messages: ChatMessagePacket[];
    currentParticipantId: string;
    onSendMessage: (text: string, replyTo?: ChatMessagePacket["replyTo"]) => void;
    messageReactions?: Map<string, Map<string, string>>;
    onReactToMessage?: (messageId: string, emoji: string) => void;
    onSendTyping: (isTyping: boolean) => void;
    typingUsers: string[];
    isEmbedded?: boolean;
    className?: string;
}

export function ChatPanel({
    isOpen,
    onClose,
    messages,
    currentParticipantId,
    onSendMessage,
    messageReactions,
    onReactToMessage,
    onSendTyping,
    typingUsers,
    isEmbedded = false,
    className = "",
}: ChatPanelProps) {
    // Draft + reply target persist in sessionStorage: the panel
    // unmounts on close (mobile drawer / desktop sidebar), which used
    // to discard an unsent message.
    const [initialDraft] = useState(() =>
        loadChatDraft(
            typeof window !== "undefined" ? window.sessionStorage : null,
            currentParticipantId,
        ),
    );
    const [inputText, setInputText] = useState(initialDraft.text);
    const [replyingTo, setReplyingTo] = useState<ChatMessagePacket | null>(
        initialDraft.replyTo
            ? {
                  type: "chat",
                  id: initialDraft.replyTo.id,
                  senderId: initialDraft.replyTo.senderId,
                  senderName: initialDraft.replyTo.senderName,
                  avatar: "",
                  text: initialDraft.replyTo.text,
                  timestamp: 0,
              }
            : null,
    );
    useEffect(() => {
        saveChatDraft(
            typeof window !== "undefined" ? window.sessionStorage : null,
            currentParticipantId,
            {
                text: inputText,
                replyTo: replyingTo
                    ? {
                          id: replyingTo.id,
                          senderId: replyingTo.senderId,
                          senderName: replyingTo.senderName,
                          text: replyingTo.text,
                      }
                    : null,
            },
        );
    }, [inputText, replyingTo, currentParticipantId]);
    const [showEmojiPicker, setShowEmojiPicker] = useState(false);
    // Desktop-only copy affordances (hover button + custom context menu).
    const [isFinePointer, setIsFinePointer] = useState(false);
    const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
    const [actionMenu, setActionMenu] = useState<{ anchor: MenuAnchor; message: ChatMessagePacket; full: boolean } | null>(null);
    const openActionMenu = (el: HTMLElement, message: ChatMessagePacket, full: boolean) => {
        const rect = el.getBoundingClientRect();
        setActionMenu({ anchor: { top: rect.top, bottom: rect.bottom, centerX: rect.left + rect.width / 2 }, message, full });
    };
    const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const longPressFired = useRef(false);
    // Roving tabindex for Reply buttons: one tab stop for the whole
    // message list (was ~2 invisible stops per message), ArrowUp/Down
    // moves between messages' Reply buttons.
    const [replyFocusId, setReplyFocusId] = useState<string | null>(null);
    const renderedMessages = messages.slice(-MAX_RENDERED_MESSAGES);
    const replyTabStopId =
        replyFocusId && renderedMessages.some((m) => m.id === replyFocusId)
            ? replyFocusId
            : renderedMessages[renderedMessages.length - 1]?.id;
    const onReplyKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        const buttons = Array.from(
            scrollRef.current?.querySelectorAll<HTMLButtonElement>("[data-reply-button]") ?? [],
        );
        const index = buttons.indexOf(event.currentTarget);
        const next = buttons[index + (event.key === "ArrowDown" ? 1 : -1)];
        next?.focus();
    };
    useEffect(() => {
        const query = window.matchMedia("(pointer: fine)");
        const update = () => setIsFinePointer(query.matches);
        update();
        query.addEventListener?.("change", update);
        return () => query.removeEventListener?.("change", update);
    }, []);
    useEffect(() => {
        if (!actionMenu) return;
        // Ignore presses inside the menu itself: closing on pointerdown
        // would unmount the emoji button before its click fires, so the
        // picker closed but no reaction was ever applied. (Relying on
        // the menu's React onPointerDown stopPropagation is not enough —
        // this native document listener can run first.)
        const close = (event?: PointerEvent) => {
            if ((event?.target as HTMLElement | null)?.closest?.('[data-message-action-menu]')) return;
            setActionMenu(null);
        };
        const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
        const closeOnMove = () => setActionMenu(null);
        document.addEventListener("pointerdown", close);
        document.addEventListener("keydown", onKey);
        window.addEventListener("resize", closeOnMove);
        document.addEventListener("scroll", closeOnMove, true);
        return () => {
            document.removeEventListener("pointerdown", close);
            document.removeEventListener("keydown", onKey);
            window.removeEventListener("resize", closeOnMove);
            document.removeEventListener("scroll", closeOnMove, true);
        };
    }, [actionMenu]);
    const copyMessage = async (message: ChatMessagePacket) => {
        setActionMenu(null);
        try {
            await navigator.clipboard.writeText(message.text);
        } catch {
            const textarea = document.createElement("textarea");
            textarea.value = message.text;
            textarea.style.position = "fixed";
            textarea.style.opacity = "0";
            document.body.appendChild(textarea);
            textarea.select();
            try { document.execCommand("copy"); } catch { /* clipboard unavailable */ }
            textarea.remove();
        }
        soundManager.vibrate(10);
        setCopiedMessageId(message.id);
        setTimeout(() => setCopiedMessageId((id) => (id === message.id ? null : id)), 1500);
    };
    const shareMessage = async (message: ChatMessagePacket) => {
        setActionMenu(null);
        const text = `${message.senderName}: ${message.text}`;
        if (typeof navigator !== "undefined" && "share" in navigator) {
            try { await navigator.share({ text }); return; } catch { /* fall through to copy */ }
        }
        await copyMessage(message);
    };
    const REACTION_EMOJIS = ["❤️", "😂", "🔥", "👍", "😮", "😢"];
    const messagesEndRef = useRef<HTMLDivElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const nearBottomRef = useRef(true);
    const typingActiveRef = useRef(false);
    const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const onSendTypingRef = useRef(onSendTyping);
    onSendTypingRef.current = onSendTyping;

    const stopTyping = () => {
        if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
        typingTimerRef.current = null;
        if (typingActiveRef.current) {
            typingActiveRef.current = false;
            onSendTypingRef.current(false);
        }
    };

    useEffect(() => () => {
        if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
        if (typingActiveRef.current) onSendTypingRef.current(false);
    }, []);

    // Scroll only when the reader is already near the bottom (or sent the
    // latest message) so reading history is never hijacked.
    useEffect(() => {
        if (!isOpen) return;
        const last = messages[messages.length - 1];
        if (nearBottomRef.current || last?.senderId === currentParticipantId) {
            messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
        }
    }, [messages, isOpen, currentParticipantId]);

    // Typing: notify once when typing starts, then debounce the stop signal.
    const autoGrow = (el: HTMLTextAreaElement | null) => {
        if (!el) return;
        el.style.height = "auto";
        el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
    };
    // Size the composer for a restored multi-line draft on open.
    useEffect(() => {
        if (isOpen) autoGrow(textareaRef.current);
    }, [isOpen]);

    const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const value = e.target.value.slice(0, MAX_CHAT_MESSAGE_CHARS);
        setInputText(value);
        autoGrow(e.target);
        if (!value.trim()) {
            stopTyping();
            return;
        }
        if (!typingActiveRef.current) {
            typingActiveRef.current = true;
            onSendTyping(true);
        }
        if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
        typingTimerRef.current = setTimeout(stopTyping, 1500);
    };

    const handleSend = () => {
        const text = inputText.trim();
        if (!text) return;

        const replyData = replyingTo
            ? {
                  id: replyingTo.id,
                  senderName: replyingTo.senderName,
                  text: replyingTo.text.slice(0, 50),
              }
            : undefined;

        onSendMessage(text.slice(0, MAX_CHAT_MESSAGE_CHARS), replyData);
        soundManager.vibrate(10);
        setInputText("");
        setReplyingTo(null);
        stopTyping();
        setShowEmojiPicker(false);
        if (textareaRef.current) {
            textareaRef.current.style.height = "auto";
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            handleSend();
        }
    };

    const addEmoji = (emoji: string) => {
        setInputText(prev => (prev + emoji).slice(0, MAX_CHAT_MESSAGE_CHARS));
        setShowEmojiPicker(false);
        textareaRef.current?.focus();
        requestAnimationFrame(() => autoGrow(textareaRef.current));
    };

    if (!isOpen) return null;

    const quickEmojis = ["❤️", "😂", "🔥", "🙌", "👀", "✨", "💯", "🎉"];

    const containerClasses = isEmbedded
        ? `chat-panel w-full h-full flex flex-col bg-[#0b0b0b] min-h-0 ${className}`
        : `chat-panel fixed inset-y-0 right-0 z-[45] w-full sm:w-96 max-sm:left-[max(0.5rem,env(safe-area-inset-left))] max-sm:right-[max(0.5rem,env(safe-area-inset-right))] max-sm:top-auto max-sm:bottom-[calc(5.5rem+env(safe-area-inset-bottom))] max-sm:h-[min(70dvh,34rem)] max-sm:w-auto max-sm:rounded-2xl bg-[#111111] border-l border-[#2a2a2a] flex flex-col shadow-2xl transition-all duration-300 ${className}`;

    return (
        <div className={containerClasses}>
            {/* Header */}
            <div className={`flex items-center justify-between px-4 py-3.5 border-b border-[#252525] bg-[#0b0b0b]/95 backdrop-blur-sm ${isEmbedded ? "max-lg:hidden" : ""}`}>
                <div className="flex items-center gap-2">
                    <MessageSquare className="w-5 h-5 text-brand" />
                    <h2 className="font-bold text-white text-sm">Messages ({messages.length})</h2>
                </div>
                <button
                    onClick={onClose}
                    className="min-w-11 min-h-11 grid place-items-center rounded-lg text-gray-400 hover:text-white hover:bg-[#1a1a1a] transition-colors"
                    aria-label="Close chat"
                >
                    <X className="w-5 h-5" />
                </button>
            </div>

            {/* Messages Scroll Area */}
            <div ref={scrollRef} onScroll={() => { const el = scrollRef.current; if (el) nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120; }} className="flex-1 overflow-y-auto scrollable-panel p-4 space-y-3.5" role="log" aria-live="polite" aria-relevant="additions" aria-label="Room messages">
                {messages.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-300">
                        <div className="w-12 h-12 rounded-2xl bg-[#151515] border border-[#292929] flex items-center justify-center mb-3 text-brand">
                            <MessageSquare className="w-6 h-6" />
                        </div>
                        <p className="text-sm font-semibold text-slate-400">No messages yet</p>
                        <p className="text-xs text-slate-300 mt-1">
                            Say hello! Messages stay private and ephemeral to this session.
                        </p>
                    </div>
                ) : (
                    renderedMessages.map(msg => {
                        const isMe = msg.senderId === currentParticipantId;
                        const timeStr = new Date(msg.timestamp).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                        });

                        return (
                            <div key={msg.id} className={`flex flex-col ${isMe ? "items-end" : "items-start"}`}>
                                {/* Reply reference preview */}
                                {msg.replyTo && (
                                    <div className="flex items-center gap-1 text-[11px] text-slate-400 mb-0.5 px-2">
                                        <CornerDownRight className="w-3 h-3 text-slate-300" />
                                        <span>replying to {msg.replyTo.senderName}:</span>
                                        <span className="italic truncate max-w-[140px]">
                                            &quot;{msg.replyTo.text}&quot;
                                        </span>
                                    </div>
                                )}

                                <div className={`flex gap-2 max-w-[85%] ${isMe ? "flex-row-reverse" : "flex-row"}`}>
                                    <AvatarPortrait
                                        avatarId={msg.avatar || msg.senderId}
                                        size={28}
                                        className="mt-0.5 border border-white/10"
                                    />
                                    <div>
                                        <div
                                            className={`flex items-baseline gap-2 mb-1 ${
                                                isMe ? "justify-end" : "justify-start"
                                            }`}
                                        >
                                            <span className="text-xs font-semibold text-slate-300">
                                                {isMe ? "You" : msg.senderName}
                                            </span>
                                            <span className="text-[10px] text-slate-300">{timeStr}</span>
                                            {msg.deliveryStatus === "failed" && (<span className="text-[10px] font-semibold text-red-400" role="alert">Not delivered</span>)}
                                        </div>

                                        <div className="group relative">
                                        <div
                                            role="button"
                                            tabIndex={-1}
                                            aria-label="Message actions"
                                            onClick={(event) => {
                                                if (longPressFired.current) { longPressFired.current = false; return; }
                                                if ((event.target as HTMLElement).closest("a,button")) return;
                                                openActionMenu(event.currentTarget, msg, false);
                                            }}
                                            onContextMenu={(event) => { event.preventDefault(); openActionMenu(event.currentTarget, msg, true); }}
                                            onPointerDown={(event) => {
                                                if (isFinePointer) return;
                                                longPressFired.current = false;
                                                const el = event.currentTarget;
                                                longPressTimer.current = setTimeout(() => {
                                                    longPressFired.current = true;
                                                    soundManager.vibrate(15);
                                                    openActionMenu(el, msg, true);
                                                }, 450);
                                            }}
                                            onPointerUp={() => { if (longPressTimer.current) clearTimeout(longPressTimer.current); }}
                                            onPointerLeave={() => { if (longPressTimer.current) clearTimeout(longPressTimer.current); }}
                                            onPointerCancel={() => { if (longPressTimer.current) clearTimeout(longPressTimer.current); }}
                                            className={`relative px-3 py-2 rounded-2xl text-xs break-words [overflow-wrap:anywhere] min-w-0 shadow-sm select-none [-webkit-touch-callout:none] ${
                                                isMe
                                                    ? "bg-brand text-black rounded-tr-none"
                                                    : "bg-[#1a1a1a] border border-[#303030] text-gray-100 rounded-tl-none"
                                            }`}
                                        >
                                            <span>{renderMessageText(msg.text)}</span>
                                        </div>
                                        {isFinePointer && (
                                            <div className={`absolute -top-4 ${isMe ? "right-1" : "left-1"} z-10 flex items-center gap-0.5 rounded-full border border-white/15 bg-[#161616] px-1 py-0.5 shadow-xl opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto transition-opacity`}>
                                                <button type="button" aria-label="React to message" title="React" onClick={(e) => openActionMenu(e.currentTarget, msg, false)} className="grid h-7 w-7 place-items-center rounded-full text-slate-300 hover:bg-white/10 hover:text-white"><Smile className="w-3.5 h-3.5" /></button>
                                                <button type="button" data-reply-button tabIndex={msg.id === replyTabStopId ? 0 : -1} onFocus={() => setReplyFocusId(msg.id)} onKeyDown={onReplyKeyDown} aria-label={`Reply to ${msg.senderName}`} title="Reply" onClick={() => { setReplyingTo(msg); textareaRef.current?.focus(); }} className="grid h-7 w-7 place-items-center rounded-full text-slate-300 hover:bg-white/10 hover:text-white"><Reply className="w-3.5 h-3.5" /></button>
                                                <button type="button" aria-label="Copy message" title="Copy" onClick={() => copyMessage(msg)} className="grid h-7 w-7 place-items-center rounded-full text-slate-300 hover:bg-white/10 hover:text-white">{copiedMessageId === msg.id ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}</button>
                                                <button type="button" aria-label="Share message" title="Share" onClick={() => shareMessage(msg)} className="grid h-7 w-7 place-items-center rounded-full text-slate-300 hover:bg-white/10 hover:text-white"><Share2 className="w-3.5 h-3.5" /></button>
                                            </div>
                                        )}
                                        {(() => {
                                            const reactions = messageReactions?.get(msg.id);
                                            if (!reactions?.size) return null;
                                            const counts = new Map<string, number>();
                                            reactions.forEach((e) => counts.set(e, (counts.get(e) ?? 0) + 1));
                                            return (
                                                <div className={`mt-1 flex flex-wrap gap-1 ${isMe ? "justify-end" : "justify-start"}`} aria-label="Message reactions">
                                                    {[...counts.entries()].map(([emoji, count]) => (
                                                        <button key={emoji} type="button" onClick={() => { soundManager.vibrate(10); onReactToMessage?.(msg.id, emoji); }} aria-label={`${emoji} reaction, ${count}`} className={`flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] ${reactions.get(currentParticipantId) === emoji ? "border-brand/60 bg-brand/15 text-white" : "border-white/10 bg-white/[0.05] text-slate-300"}`}>
                                                            <span>{emoji}</span>{count > 1 && <span>{count}</span>}
                                                        </button>
                                                    ))}
                                                </div>
                                            );
                                        })()}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        );
                    })
                )}
                <div ref={messagesEndRef} />
            </div>

            {/* Typing indicator */}
            {typingUsers.length > 0 && (
                <div className="px-4 py-1 text-[11px] text-violet-400 italic flex items-center gap-1.5 animate-pulse bg-slate-950/40 border-t border-slate-800/40">
                    <div className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-ping" />
                    <span>
                        {typingUsers.join(", ")} {typingUsers.length === 1 ? "is" : "are"} typing...
                    </span>
                </div>
            )}

            {/* Replying banner */}
            {replyingTo && (
                <div className="flex items-center justify-between px-3 py-1.5 bg-violet-950/60 border-t border-violet-900/60 text-xs text-violet-200">
                    <div className="flex items-center gap-1.5 truncate">
                        <CornerDownRight className="w-3.5 h-3.5 text-violet-400 flex-shrink-0" />
                        <span className="font-semibold text-violet-300">{replyingTo.senderName}:</span>
                        <span className="truncate italic text-violet-200">{replyingTo.text}</span>
                    </div>
                    <button onClick={() => setReplyingTo(null)} aria-label="Cancel reply" className="min-w-11 min-h-11 grid place-items-center hover:text-white rounded">
                        <X className="w-3.5 h-3.5" />
                    </button>
                </div>
            )}

            {/* Quick emoji drawer */}
            {showEmojiPicker && (
                <div className="p-2 border-t border-slate-800 bg-slate-950 flex flex-wrap gap-2 justify-center">
                    {quickEmojis.map(e => (
                        <button
                            key={e}
                            type="button"
                            aria-label={`Insert emoji ${e}`}
                            onClick={() => addEmoji(e)}
                            className="grid min-h-11 min-w-11 place-items-center text-lg p-1.5 rounded-lg hover:bg-slate-800 transition-transform active:scale-125"
                        >
                            {e}
                        </button>
                    ))}
                </div>
            )}

            {/* Portal to body: the mobile chat sheet has overflow-hidden, which clipped this fixed menu (reactions cut off at the sheet header). */}
            {actionMenu && typeof document !== "undefined" && createPortal(
                <div
                    role="menu"
                    data-message-action-menu
                    aria-label="Message actions"
                    className="fixed z-[90] w-60 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-white/15 bg-[#161616]/95 p-2 shadow-2xl backdrop-blur"
                    style={placeMenu(actionMenu.anchor, 240, actionMenu.full ? 200 : 56, window.innerWidth, window.innerHeight)}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <div className="flex items-center justify-between px-1" role="group" aria-label="React to message">
                        {REACTION_EMOJIS.map((emoji) => (
                            <button
                                key={emoji}
                                type="button"
                                aria-label={`React ${emoji}`}
                                onClick={() => { soundManager.vibrate(10); onReactToMessage?.(actionMenu.message.id, emoji); setActionMenu(null); }}
                                className={`grid h-10 w-10 place-items-center rounded-full text-lg transition-transform hover:scale-125 hover:bg-white/10 ${messageReactions?.get(actionMenu.message.id)?.get(currentParticipantId) === emoji ? "bg-brand/20 ring-1 ring-brand/60" : ""}`}
                            >
                                {emoji}
                            </button>
                        ))}
                    </div>
                    {actionMenu.full && (
                        <div className="mt-1 border-t border-white/10 pt-1">
                            <button role="menuitem" onClick={() => { setReplyingTo(actionMenu.message); setActionMenu(null); textareaRef.current?.focus(); }} className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-slate-100 hover:bg-white/10">
                                <Reply className="w-4 h-4 text-slate-400" /> Reply
                            </button>
                            <button role="menuitem" onClick={() => copyMessage(actionMenu.message)} className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-slate-100 hover:bg-white/10">
                                <Copy className="w-4 h-4 text-slate-400" /> Copy
                            </button>
                            <button role="menuitem" onClick={() => shareMessage(actionMenu.message)} className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-slate-100 hover:bg-white/10">
                                <Share2 className="w-4 h-4 text-slate-400" /> Share
                            </button>
                        </div>
                    )}
                </div>,
                document.body,
            )}

            {/* Message Composer */}
            <div className="p-3 border-t border-slate-800 bg-slate-900/90">
                <div className="flex items-end gap-2 bg-black border border-[#303030] rounded-xl p-1.5 focus-within:border-brand transition-colors">
                    <button
                        type="button"
                        aria-label="Insert emoji"
                        aria-expanded={showEmojiPicker}
                        onClick={() => setShowEmojiPicker(prev => !prev)}
                        className="min-w-11 min-h-11 grid place-items-center text-slate-300 hover:text-slate-100 rounded-lg hover:bg-slate-800/60 transition-colors"
                    >
                        <Smile className="w-4 h-4" />
                    </button>

                    <textarea
                        ref={textareaRef}
                        aria-label="Chat message"
                        maxLength={MAX_CHAT_MESSAGE_CHARS}
                        rows={1}
                        value={inputText}
                        onChange={handleInputChange}
                        onKeyDown={handleKeyDown}
                        placeholder="Send message to room..."
                        className="flex-1 min-w-0 overflow-y-auto bg-transparent text-xs text-white placeholder-slate-400 focus:outline-none resize-none max-h-28 py-1.5"
                    />

                    <button
                        type="button"
                        aria-label="Send message"
                        onClick={handleSend}
                        disabled={!inputText.trim()}
                        className="min-w-11 min-h-11 grid place-items-center rounded-lg bg-brand hover:bg-cyan-300 text-black disabled:opacity-40 disabled:hover:bg-brand transition-colors"
                    >
                        <Send className="w-4 h-4" />
                    </button>
                </div>
                <div className="mt-1 flex justify-end">
                    <span aria-hidden="true" className={`text-[10px] ${inputText.length >= MAX_CHAT_MESSAGE_CHARS ? "text-rose-300" : "text-slate-300"}`}>
                        {inputText.length}/{MAX_CHAT_MESSAGE_CHARS}
                    </span>
                    <span className="sr-only" role="status">
                        {inputText.length >= MAX_CHAT_MESSAGE_CHARS
                            ? "Message length limit reached"
                            : inputText.length >= MAX_CHAT_MESSAGE_CHARS - 100
                              ? `${MAX_CHAT_MESSAGE_CHARS - inputText.length} characters remaining`
                              : ""}
                    </span>
                </div>
            </div>
        </div>
    );
}
