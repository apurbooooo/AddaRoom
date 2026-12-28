export type RoomCapacity = 2 | 3 | 4 | 5 | 6;

export type RoomStatus = "active" | "locked" | "ended";

export type ParticipantRole = "host" | "member";

export interface RoomSettings {
  allowScreenShare: boolean;
  allowChat: boolean;
}

export interface RoomModel {
  id: string;
  roomCode: string;
  title: string;
  capacity: RoomCapacity;
  status: RoomStatus;
  hostParticipantId: string | null;
  roomPasswordHash: string | null;
  createdAt: Date;
  expiresAt: Date;
  settings: RoomSettings;
}

export interface ParticipantModel {
  id: string;
  roomId: string;
  displayName: string;
  avatar: string;
  role: ParticipantRole;
  sessionSecretHash: string;
  joinedAt: Date;
  lastSeenAt: Date;
  leftAt: Date | null;
  canScreenShare: boolean;
  isMutedByHost: boolean;
}

export interface PublicParticipant {
  id: string;
  displayName: string;
  avatar: string;
  role: ParticipantRole;
  joinedAt: string;
  canScreenShare: boolean;
  isMutedByHost: boolean;
}

/**
 * Minimal public room info returned by GET /api/rooms/[code].
 * The endpoint no longer discloses the participant roster or host identity;
 * `participants`/`hostName` are optional legacy fields that older responses
 * may still carry and must not be relied on.
 */
export interface PublicRoomInfo {
  code: string;
  /** Legacy alias of `code`, normalized client-side when absent. */
  roomCode: string;
  title: string;
  capacity: RoomCapacity;
  status: RoomStatus;
  participantCount: number;
  hasPassword: boolean;
  createdAt?: string;
  expiresAt?: string;
  hostName?: string;
  participants?: PublicParticipant[];
}

// Client Session Token saved in localStorage or cookie
export interface ClientSession {
  roomId: string;
  roomCode: string;
  participantId: string;
  sessionSecret: string;
  displayName: string;
  avatar: string;
  role: ParticipantRole;
  /** Epoch ms after which the stored session must be dropped client-side. */
  expiresAt?: number;
}

// LiveKit Realtime Data Packets
export interface ChatMessagePacket {
  type: "chat";
  id: string;
  senderId: string;
  senderName: string;
  avatar: string;
  text: string;
  timestamp: number;
  replyTo?: {
    id: string;
    senderName: string;
    text: string;
  };
  /** Local-only delivery state; never trusted from the wire. */
  deliveryStatus?: "sent" | "failed";
}

export interface ReactionPacket {
  type: "reaction";
  id: string;
  senderId: string;
  senderName: string;
  emoji: string;
  timestamp: number;
}

export interface MessageReactionPacket {
  type: "message_reaction";
  id: string;
  senderId: string;
  senderName: string;
  messageId: string;
  /** null removes the sender's reaction from the message. */
  emoji: string | null;
  timestamp: number;
}

export interface TypingPacket {
  type: "typing";
  senderId: string;
  senderName: string;
  isTyping: boolean;
}

export interface HandRaisePacket {
  type: "hand_raise";
  senderId: string;
  senderName: string;
  isRaised: boolean;
}

export interface HostCommandPayload {
  locked?: boolean;
  title?: string;
  hasPassword?: boolean;
  muted?: boolean;
  canScreenShare?: boolean;
  newHostId?: string;
}

export interface HostCommandPacket {
  type: "host_command";
  action:
    | "kick"
    | "mute"
    | "lock_state"
    | "room_ended"
    | "host_transferred"
    | "title_changed"
    | "password_state";
  targetParticipantId?: string;
  payload?: HostCommandPayload;
}

export interface ZoomPresencePacket {
  type: "zoom_presence";
  senderId: string;
  senderName: string;
  isZoomed: boolean;
  scale: number;
}

export type LiveKitDataPacket =
  | ChatMessagePacket
  | ReactionPacket
  | MessageReactionPacket
  | TypingPacket
  | HandRaisePacket
  | HostCommandPacket
  | ZoomPresencePacket;

export interface NetworkTelemetryPacket {
  type: "network_telemetry";
  version: 1;
  rttMs: number | null;
  sentAt: number;
  packetLossPercent?: number | null;
  jitterMs?: number | null;
  bitrateKbps?: number | null;
  resolution?: string | null;
  fps?: number | null;
}

export type ScreenShareQualityMode = "auto" | "movie" | "high" | "high60" | "balanced" | "saver";

export type ConnectionQualityStatus = "excellent" | "good" | "moderate" | "poor" | "lost" | "unknown";

export interface OverlayChatConfig {
  enabled: boolean;
  opacity: number; // 0.2 to 1.0
  position: "mid-right" | "bottom-left" | "bottom-right" | "top-left" | "top-right";
  fadeOutSeconds: number; // 3 to 15
  hideOwnMessages: boolean;
  // One-time migration markers: configs saved before the overlay moved
  // to the right side, then to mid-right, are moved once each; after
  // that the user's chosen position is respected as-is.
  rightSideMigrated?: boolean;
  midRightMigrated?: boolean;
}

// Watch Party — Media Queue & Playback Sync
export interface MediaQueueItem {
  id: string;
  type: "youtube" | "spotify" | "soundcloud" | "file" | "url";
  title: string;
  src: string;
  addedBy: string;
  addedByName: string;
}

export interface PlaybackSyncPacket {
  type: "playback_sync";
  action: "play" | "pause" | "seek" | "next" | "queue_update";
  currentTime?: number;
  sentAt?: number;
  version?: number;
  itemId?: string;
  queue?: MediaQueueItem[];
  currentIndex?: number;
}
