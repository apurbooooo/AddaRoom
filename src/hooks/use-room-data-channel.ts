"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { Room, RoomEvent } from "livekit-client";
import { z } from "zod";
import {
  ChatMessagePacket,
  ReactionPacket,
  MessageReactionPacket,
  TypingPacket,
  HandRaisePacket,
  HostCommandPacket,
  LiveKitDataPacket,
  ZoomPresencePacket,
} from "@/types";
import { MAX_ZOOM_SCALE, ZOOM_PRESENCE_TTL_MS, pruneZoomers, type ZoomerPresence } from "@/lib/viewing-options";
import { soundManager } from "@/lib/sound-effects";

export interface ActiveReactionItem extends ReactionPacket {
  id: string;
}

export const MAX_CHAT_MESSAGE_CHARS = 2000;
export const MAX_CHAT_MESSAGES = 300;
const MAX_SEEN_IDS = 500;
const MAX_ACTIVE_REACTIONS = 30;
/** Sound + vibration for incoming chat/reactions fire at most once per second. */
const NOTIFY_THROTTLE_MS = 1000;
const TYPING_RESEND_MS = 2000;
const REACTION_SEND_MIN_INTERVAL_MS = 200;

const idSchema = z.string().min(1).max(128);
const nameSchema = z.string().min(1).max(80);
const timestampSchema = z
  .number()
  .finite()
  .refine((value) => value <= Date.now() + 5 * 60 * 1000 && value >= Date.now() - 24 * 60 * 60 * 1000, {
    message: "timestamp out of range",
  });

const chatPacketSchema = z.object({
  type: z.literal("chat"),
  id: idSchema,
  senderId: idSchema,
  senderName: nameSchema,
  avatar: z.string().min(1).max(128),
  text: z.string().min(1).max(MAX_CHAT_MESSAGE_CHARS),
  timestamp: timestampSchema,
  replyTo: z
    .object({
      id: idSchema,
      senderName: nameSchema,
      text: z.string().max(500),
    })
    .optional(),
});

const reactionPacketSchema = z.object({
  type: z.literal("reaction"),
  id: idSchema,
  senderId: idSchema,
  senderName: nameSchema,
  emoji: z.string().min(1).max(32),
  timestamp: timestampSchema,
});

export const MESSAGE_REACTION_EMOJIS = ["❤️", "😂", "🔥", "👍", "😮", "😢"] as const;
/**
 * Pure toggle/apply for message reactions: returns a new map with
 * `emoji` set for (messageId, senderId), or removed when emoji is null.
 * Used for BOTH the local optimistic update and remote packets so the
 * sender's own reaction renders immediately, not only after a broadcast
 * round-trip (LiveKit never echoes data back to its sender).
 */
export function applyMessageReaction(
  prev: Map<string, Map<string, string>>,
  messageId: string,
  senderId: string,
  emoji: string | null,
): Map<string, Map<string, string>> {
  const next = new Map(prev);
  const forMessage = new Map(next.get(messageId) ?? []);
  if (emoji) forMessage.set(senderId, emoji);
  else forMessage.delete(senderId);
  if (forMessage.size) next.set(messageId, forMessage);
  else next.delete(messageId);
  return next;
}

const messageReactionPacketSchema = z.object({
  type: z.literal("message_reaction"),
  id: idSchema,
  senderId: idSchema,
  senderName: nameSchema,
  messageId: idSchema,
  emoji: z.enum(MESSAGE_REACTION_EMOJIS).nullable(),
  timestamp: timestampSchema,
});

const typingPacketSchema = z.object({
  type: z.literal("typing"),
  senderId: idSchema,
  senderName: nameSchema,
  isTyping: z.boolean(),
});

const handRaisePacketSchema = z.object({
  type: z.literal("hand_raise"),
  senderId: idSchema,
  senderName: nameSchema,
  isRaised: z.boolean(),
});

const hostCommandPacketSchema = z.object({
  type: z.literal("host_command"),
  action: z.enum([
    "kick",
    "mute",
    "lock_state",
    "room_ended",
    "host_transferred",
    "title_changed",
    "password_state",
  ]),
  targetParticipantId: idSchema.optional(),
  payload: z
    .object({
      locked: z.boolean().optional(),
      title: z.string().min(1).max(120).optional(),
      hasPassword: z.boolean().optional(),
      muted: z.boolean().optional(),
      canScreenShare: z.boolean().optional(),
      newHostId: idSchema.optional(),
    })
    .optional(),
});

const zoomPresencePacketSchema = z.object({
  type: z.literal("zoom_presence"),
  senderId: idSchema,
  senderName: nameSchema,
  isZoomed: z.boolean(),
  scale: z.number().finite().min(1).max(MAX_ZOOM_SCALE),
});

const dataPacketSchema = z.discriminatedUnion("type", [
  chatPacketSchema,
  reactionPacketSchema,
  messageReactionPacketSchema,
  typingPacketSchema,
  handRaisePacketSchema,
  hostCommandPacketSchema,
  zoomPresencePacketSchema,
]);

/**
 * Validates an untrusted data-channel payload. Unknown fields are stripped,
 * oversize/malformed packets return null. `deliveryStatus` is local-only and
 * never accepted from the wire.
 */
export function validateDataPacket(value: unknown): LiveKitDataPacket | null {
  const parsed = dataPacketSchema.safeParse(value);
  if (!parsed.success) return null;
  return parsed.data as LiveKitDataPacket;
}

/**
 * Validates whether an incoming moderation data-channel packet is authorized.
 *
 * A packet is authorized ONLY if:
 * 1) Server-Originated:
 *    - `participant` is absent (null/undefined)
 *    - `participantIdentity` is absent (null/undefined or empty string "")
 *    - `topic` is exactly "server-room-control"
 * OR
 * 2) Host-Participant-Originated:
 *    - `authorizedHostId` is defined and non-empty
 *    - `participant` is present and has `identity` matching `authorizedHostId`
 *    - If `participantIdentity` is present, it must be consistent and match `participant.identity`
 */
export function isModerationPacketAuthorized(
  participant: { identity?: string } | undefined | null,
  topic: string | undefined,
  authorizedHostId: string | undefined,
  participantIdentity?: string,
): boolean {
  const effectiveParticipantIdentity = participantIdentity?.trim() || undefined;
  const participantObjIdentity = participant?.identity?.trim() || undefined;

  const isAbsentParticipant = !participant;
  const isAbsentIdentity = !effectiveParticipantIdentity;
  const isServerTopic = topic === "server-room-control";

  if (isAbsentParticipant && isAbsentIdentity && isServerTopic) {
    return true;
  }

  const hostId = authorizedHostId?.trim();
  if (!hostId) return false;
  if (!participantObjIdentity) return false;
  if (effectiveParticipantIdentity && participantObjIdentity !== effectiveParticipantIdentity) {
    return false;
  }
  return participantObjIdentity === hostId;
}

function trimSeenIds(seen: Set<string>) {
  while (seen.size > MAX_SEEN_IDS) {
    const oldest = seen.values().next().value;
    if (oldest === undefined) break;
    seen.delete(oldest);
  }
}

export interface RoomDataChannelOptions {
  /** Called for authorized host commands other than kick/room_ended. */
  onHostCommand?: (packet: HostCommandPacket) => void;
}

export function useRoomDataChannel(
  room: Room | undefined,
  currentParticipantId: string,
  currentParticipantName: string,
  currentAvatar: string,
  authorizedHostId?: string,
  options?: RoomDataChannelOptions,
) {
  const [messages, setMessages] = useState<ChatMessagePacket[]>([]);
  const [typingUsers, setTypingUsers] = useState<Map<string, string>>(new Map());
  const [raisedHands, setRaisedHands] = useState<Set<string>>(new Set());
  const [activeReactions, setActiveReactions] = useState<ActiveReactionItem[]>([]);
  // messageId -> senderId -> emoji (one reaction per person per message)
  const [messageReactions, setMessageReactions] = useState<Map<string, Map<string, string>>>(new Map());
  const [kicked, setKicked] = useState(false);
  const [ended, setEnded] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [zoomers, setZoomers] = useState<ZoomerPresence[]>([]);

  const typingTimeouts = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const reactionTimeouts = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const seenMessageIds = useRef<Set<string>>(new Set());
  const seenReactionIds = useRef<Set<string>>(new Set());
  const knownMessageIds = useRef<Set<string>>(new Set());
  const lastMessageReactionAt = useRef<Map<string, number>>(new Map());
  const lastOwnMessageReactionAt = useRef(0);
  const lastNotifyAt = useRef(0);
  const lastTypingSentAt = useRef(0);
  const typingActiveRef = useRef(false);
  const lastReactionSentAt = useRef(0);
  const lastZoomSentAt = useRef(0);
  const zoomStateSentRef = useRef(false);
  const onHostCommandRef = useRef(options?.onHostCommand);
  onHostCommandRef.current = options?.onHostCommand;

  const notifyIncoming = useCallback((kind: "chat" | "reaction") => {
    const now = Date.now();
    if (now - lastNotifyAt.current < NOTIFY_THROTTLE_MS) return;
    lastNotifyAt.current = now;
    if (kind === "chat") {
      soundManager.playMessage();
      soundManager.vibrate(35);
    } else {
      soundManager.playReaction();
      soundManager.vibrate(15);
    }
  }, []);

  const scheduleReactionRemoval = useCallback((id: string) => {
    const existing = reactionTimeouts.current.get(id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      reactionTimeouts.current.delete(id);
      setActiveReactions((prev) => prev.filter((r) => r.id !== id));
    }, 3500);
    reactionTimeouts.current.set(id, timer);
  }, []);

  // Handle incoming data packets
  useEffect(() => {
    if (!room) return;

    const clearParticipantEphemera = (identity: string) => {
      const typingTimer = typingTimeouts.current.get(identity);
      if (typingTimer) {
        clearTimeout(typingTimer);
        typingTimeouts.current.delete(identity);
      }
      setTypingUsers((prev) => {
        if (!prev.has(identity)) return prev;
        const updated = new Map(prev);
        updated.delete(identity);
        return updated;
      });
      setRaisedHands((prev) => {
        if (!prev.has(identity)) return prev;
        const next = new Set(prev);
        next.delete(identity);
        return next;
      });
      setZoomers((prev) => (prev.some((z) => z.identity === identity) ? prev.filter((z) => z.identity !== identity) : prev));
    };

    const handleParticipantDisconnected = (participant?: { identity?: string }) => {
      if (participant?.identity) clearParticipantEphemera(participant.identity);
    };

    const handleDataReceived = (
      payload: Uint8Array,
      participant?: { identity?: string; name?: string; metadata?: string } | null,
      _kind?: unknown,
      topic?: string,
      _encryptionType?: unknown,
      participantIdentity?: string,
    ) => {
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        return;
      }
      const data = validateDataPacket(raw);
      if (!data) return;

      if (data.type === "host_command") {
        if (!isModerationPacketAuthorized(participant, topic, authorizedHostId, participantIdentity)) {
          console.warn(
            "[DataChannel] Rejected unauthorized host_command from:",
            participant?.identity || participantIdentity || "unknown",
          );
          return;
        }
        if (data.action === "kick" && data.targetParticipantId === currentParticipantId) {
          setKicked(true);
        } else if (data.action === "room_ended") {
          setEnded(true);
        } else {
          onHostCommandRef.current?.(data);
        }
        return;
      }

      // Every other packet must come from the LiveKit participant it claims
      // to be from; inconsistent identity hints are rejected outright.
      const claimedIdentity = participant?.identity?.trim() || undefined;
      const hintedIdentity = participantIdentity?.trim() || undefined;
      if (claimedIdentity && hintedIdentity && claimedIdentity !== hintedIdentity) return;
      const senderIdentity = claimedIdentity ?? hintedIdentity;
      if (!senderIdentity || senderIdentity !== data.senderId) return;

      // Prefer server-issued name/avatar over self-asserted packet fields.
      const verifiedName =
        typeof participant?.name === "string" && participant.name.trim()
          ? participant.name.slice(0, 80)
          : data.senderName;
      let verifiedAvatar: string | undefined;
      if (data.type === "chat" && participant?.metadata) {
        try {
          const metadata = JSON.parse(participant.metadata) as { avatar?: unknown };
          if (typeof metadata.avatar === "string" && metadata.avatar.length <= 128) {
            verifiedAvatar = metadata.avatar;
          }
        } catch {}
      }

      switch (data.type) {
        case "chat": {
          if (seenMessageIds.current.has(data.id)) break;
          seenMessageIds.current.add(data.id);
          knownMessageIds.current.add(data.id);
          trimSeenIds(seenMessageIds.current);
          trimSeenIds(knownMessageIds.current);
          const message: ChatMessagePacket = {
            ...data,
            senderName: verifiedName,
            avatar: verifiedAvatar ?? data.avatar,
          };
          setMessages((prev) => [...prev, message].slice(-MAX_CHAT_MESSAGES));
          if (data.senderId !== currentParticipantId) notifyIncoming("chat");
          break;
        }
        case "reaction": {
          if (seenReactionIds.current.has(data.id)) break;
          seenReactionIds.current.add(data.id);
          trimSeenIds(seenReactionIds.current);
          const reaction: ReactionPacket = { ...data, senderName: verifiedName };
          setActiveReactions((prev) => [...prev.slice(-(MAX_ACTIVE_REACTIONS - 1)), reaction]);
          scheduleReactionRemoval(data.id);
          if (data.senderId !== currentParticipantId) notifyIncoming("reaction");
          break;
        }
        case "message_reaction": {
          // Only for messages we actually have; per-sender rate limit.
          if (!knownMessageIds.current.has(data.messageId)) break;
          const now = Date.now();
          if (now - (lastMessageReactionAt.current.get(data.senderId) ?? 0) < 250) break;
          lastMessageReactionAt.current.set(data.senderId, now);
          setMessageReactions((prev) =>
            applyMessageReaction(prev, data.messageId, data.senderId, data.emoji),
          );
          break;
        }
        case "typing": {
          if (data.isTyping) {
            setTypingUsers((prev) => {
              if (prev.get(data.senderId) === verifiedName) return prev;
              const updated = new Map(prev);
              updated.set(data.senderId, verifiedName);
              return updated;
            });
            const existing = typingTimeouts.current.get(data.senderId);
            if (existing) clearTimeout(existing);
            const timer = setTimeout(() => {
              typingTimeouts.current.delete(data.senderId);
              setTypingUsers((prev) => {
                if (!prev.has(data.senderId)) return prev;
                const updated = new Map(prev);
                updated.delete(data.senderId);
                return updated;
              });
            }, 3500);
            typingTimeouts.current.set(data.senderId, timer);
          } else {
            const existing = typingTimeouts.current.get(data.senderId);
            if (existing) {
              clearTimeout(existing);
              typingTimeouts.current.delete(data.senderId);
            }
            setTypingUsers((prev) => {
              if (!prev.has(data.senderId)) return prev;
              const updated = new Map(prev);
              updated.delete(data.senderId);
              return updated;
            });
          }
          break;
        }
        case "zoom_presence": {
          if (data.senderId === currentParticipantId) break;
          setZoomers((prev) => {
            const without = prev.filter((z) => z.identity !== data.senderId);
            if (!data.isZoomed) return without.length === prev.length ? prev : without;
            return [
              ...without,
              {
                identity: data.senderId,
                name: verifiedName,
                scale: data.scale,
                expiresAt: Date.now() + ZOOM_PRESENCE_TTL_MS,
              },
            ].slice(-10);
          });
          break;
        }
        case "hand_raise": {
          setRaisedHands((prev) => {
            if (prev.has(data.senderId) === data.isRaised) return prev;
            const next = new Set(prev);
            if (data.isRaised) next.add(data.senderId);
            else next.delete(data.senderId);
            return next;
          });
          break;
        }
      }
    };

    room.on(RoomEvent.DataReceived, handleDataReceived);
    room.on(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);

    return () => {
      room.off(RoomEvent.DataReceived, handleDataReceived);
      room.off(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
      typingTimeouts.current.forEach((t) => clearTimeout(t));
      typingTimeouts.current.clear();
      reactionTimeouts.current.forEach((t) => clearTimeout(t));
      reactionTimeouts.current.clear();
    };
  }, [room, currentParticipantId, authorizedHostId, notifyIncoming, scheduleReactionRemoval]);

  // Zoom presence expires without heartbeat (viewer closed tab, etc.).
  useEffect(() => {
    if (!zoomers.length) return;
    const timer = setInterval(() => {
      setZoomers((prev) => pruneZoomers(prev, Date.now()));
    }, 3000);
    return () => clearInterval(timer);
  }, [zoomers.length]);

  // Publish generic data packet via LiveKit. Returns false on failure so
  // callers can surface it instead of silently pretending delivery.
  const publishPacket = useCallback(
    async (packet: LiveKitDataPacket, reliable = true): Promise<boolean> => {
      if (!room?.localParticipant) return false;
      try {
        const payload = new TextEncoder().encode(JSON.stringify(packet));
        await room.localParticipant.publishData(payload, { reliable });
        return true;
      } catch (err) {
        console.error("Failed to publish data packet:", err);
        return false;
      }
    },
    [room],
  );

  const sendMessage = useCallback(
    async (text: string, replyTo?: ChatMessagePacket["replyTo"]): Promise<boolean> => {
      const clean = text.trim();
      if (!clean) return false;
      if (clean.length > MAX_CHAT_MESSAGE_CHARS) {
        setSendError(
          `Message is too long (${clean.length}/${MAX_CHAT_MESSAGE_CHARS} characters). Shorten it and try again.`,
        );
        return false;
      }
      setSendError(null);

      const packet: ChatMessagePacket = {
        type: "chat",
        id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        senderId: currentParticipantId,
        senderName: currentParticipantName,
        avatar: currentAvatar,
        text: clean,
        timestamp: Date.now(),
        replyTo,
      };

      seenMessageIds.current.add(packet.id);
      knownMessageIds.current.add(packet.id);
      trimSeenIds(seenMessageIds.current);
      trimSeenIds(knownMessageIds.current);
      setMessages((prev) => [...prev, packet].slice(-MAX_CHAT_MESSAGES));

      const delivered = await publishPacket(packet, true);
      if (!delivered) {
        setMessages((prev) =>
          prev.map((message) =>
            message.id === packet.id ? { ...message, deliveryStatus: "failed" as const } : message,
          ),
        );
        setSendError("Your message could not be delivered. Check your connection and try again.");
        return false;
      }
      return true;
    },
    [currentParticipantId, currentParticipantName, currentAvatar, publishPacket],
  );

  const sendReaction = useCallback(
    async (emoji: string): Promise<boolean> => {
      const now = Date.now();
      if (now - lastReactionSentAt.current < REACTION_SEND_MIN_INTERVAL_MS) return false;
      lastReactionSentAt.current = now;

      const packet: ReactionPacket = {
        type: "reaction",
        id: `rx_${now}_${Math.random().toString(36).slice(2, 9)}`,
        senderId: currentParticipantId,
        senderName: currentParticipantName,
        emoji: emoji.slice(0, 32),
        timestamp: now,
      };

      seenReactionIds.current.add(packet.id);
      trimSeenIds(seenReactionIds.current);
      setActiveReactions((prev) => [...prev.slice(-(MAX_ACTIVE_REACTIONS - 1)), packet]);
      scheduleReactionRemoval(packet.id);
      notifyIncoming("reaction");

      return publishPacket(packet, false);
    },
    [currentParticipantId, currentParticipantName, publishPacket, scheduleReactionRemoval, notifyIncoming],
  );

  const sendMessageReaction = useCallback(
    async (messageId: string, emoji: string): Promise<boolean> => {
      if (!(MESSAGE_REACTION_EMOJIS as readonly string[]).includes(emoji)) return false;
      const now = Date.now();
      if (now - lastOwnMessageReactionAt.current < 250) return false;
      lastOwnMessageReactionAt.current = now;
      const mine = messageReactions.get(messageId)?.get(currentParticipantId);
      const nextEmoji = mine === emoji ? null : emoji;
      // Optimistic local apply: LiveKit does not echo data to its
      // sender, so without this the own reaction never renders.
      setMessageReactions((prev) =>
        applyMessageReaction(prev, messageId, currentParticipantId, nextEmoji),
      );
      const packet: MessageReactionPacket = {
        type: "message_reaction",
        id: `mr_${now}_${Math.random().toString(36).slice(2, 9)}`,
        senderId: currentParticipantId,
        senderName: currentParticipantName,
        messageId,
        emoji: nextEmoji as MessageReactionPacket["emoji"],
        timestamp: now,
      };
      return publishPacket(packet, true);
    },
    [currentParticipantId, currentParticipantName, messageReactions, publishPacket],
  );

  // Sender-side typing debounce: at most one "typing" packet per
  // TYPING_RESEND_MS while typing; "stopped" is always sent immediately.
  const sendTyping = useCallback(
    async (isTyping: boolean): Promise<boolean> => {
      const now = Date.now();
      if (isTyping) {
        if (typingActiveRef.current && now - lastTypingSentAt.current < TYPING_RESEND_MS) {
          return true;
        }
        typingActiveRef.current = true;
        lastTypingSentAt.current = now;
      } else {
        if (!typingActiveRef.current) return true;
        typingActiveRef.current = false;
        lastTypingSentAt.current = 0;
      }
      const packet: TypingPacket = {
        type: "typing",
        senderId: currentParticipantId,
        senderName: currentParticipantName,
        isTyping,
      };
      return publishPacket(packet, false);
    },
    [currentParticipantId, currentParticipantName, publishPacket],
  );

  const toggleHandRaise = useCallback(
    async (isCurrentlyRaised: boolean): Promise<boolean> => {
      const nextRaised = !isCurrentlyRaised;
      setRaisedHands((prev) => {
        const next = new Set(prev);
        if (nextRaised) next.add(currentParticipantId);
        else next.delete(currentParticipantId);
        return next;
      });

      const packet: HandRaisePacket = {
        type: "hand_raise",
        senderId: currentParticipantId,
        senderName: currentParticipantName,
        isRaised: nextRaised,
      };
      return publishPacket(packet, true);
    },
    [currentParticipantId, currentParticipantName, publishPacket],
  );

  const sendHostBroadcast = useCallback(
    async (
      action: HostCommandPacket["action"],
      targetParticipantId?: string,
      payload?: HostCommandPacket["payload"],
    ): Promise<boolean> => {
      const packet: HostCommandPacket = {
        type: "host_command",
        action,
        ...(targetParticipantId ? { targetParticipantId } : {}),
        ...(payload ? { payload } : {}),
      };
      return publishPacket(packet, true);
    },
    [publishPacket],
  );

  // Zoom presence: state changes send immediately, heartbeats while
  // zoomed are throttled to one packet per 4s. Unreliable delivery is
  // fine — the heartbeat/expiry pair self-heals.
  const sendZoomPresence = useCallback(
    async (isZoomed: boolean, scale: number): Promise<boolean> => {
      const now = Date.now();
      const stateChanged = zoomStateSentRef.current !== isZoomed;
      if (!stateChanged && now - lastZoomSentAt.current < 4000) return true;
      zoomStateSentRef.current = isZoomed;
      lastZoomSentAt.current = now;
      const packet: ZoomPresencePacket = {
        type: "zoom_presence",
        senderId: currentParticipantId,
        senderName: currentParticipantName,
        isZoomed,
        scale: Math.min(MAX_ZOOM_SCALE, Math.max(1, Number.isFinite(scale) ? scale : 1)),
      };
      return publishPacket(packet, false);
    },
    [currentParticipantId, currentParticipantName, publishPacket],
  );

  const clearSendError = useCallback(() => setSendError(null), []);

  return {
    messages,
    activeReactions,
    typingUsers: Array.from(typingUsers.values()),
    raisedHands,
    kicked,
    ended,
    sendError,
    clearSendError,
    sendMessage,
    sendReaction,
    messageReactions,
    sendMessageReaction,
    sendTyping,
    toggleHandRaise,
    sendHostBroadcast,
    zoomers,
    sendZoomPresence,
  };
}
