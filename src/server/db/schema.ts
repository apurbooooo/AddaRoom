import { pgTable, varchar, integer, timestamp, boolean, jsonb, index, uniqueIndex, doublePrecision, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const rooms = pgTable("rooms", {
  id: varchar("id", { length: 64 }).primaryKey(),
  roomCode: varchar("room_code", { length: 32 }).notNull().unique(),
  title: varchar("title", { length: 120 }).notNull(),
  capacity: integer("capacity").notNull().default(6),
  status: varchar("status", { length: 24 }).notNull().default("active"), // 'active' | 'locked' | 'ended'
  hostParticipantId: varchar("host_participant_id", { length: 64 }),
  roomPasswordHash: varchar("room_password_hash", { length: 128 }), // nullable — set when host sets a password
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  settings: jsonb("settings").$type<{
    allowScreenShare: boolean;
    allowChat: boolean;
  }>().default({ allowScreenShare: true, allowChat: true }),
}, (table) => [
  index("rooms_code_idx").on(table.roomCode),
  index("rooms_status_idx").on(table.status),
  index("rooms_expires_at_idx").on(table.expiresAt),
]);

export const participants = pgTable("participants", {
  id: varchar("id", { length: 64 }).primaryKey(),
  roomId: varchar("room_id", { length: 64 }).notNull().references(() => rooms.id, { onDelete: "cascade" }),
  displayName: varchar("display_name", { length: 50 }).notNull(),
  avatar: varchar("avatar", { length: 64 }).notNull().default("👋"),
  role: varchar("role", { length: 24 }).notNull().default("member"), // 'host' | 'member'
  sessionSecretHash: varchar("session_secret_hash", { length: 128 }).notNull(),
  joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  leftAt: timestamp("left_at", { withTimezone: true }),
  canScreenShare: boolean("can_screen_share").notNull().default(true),
  isMutedByHost: boolean("is_muted_by_host").notNull().default(false),
}, (table) => [
  index("participants_room_id_idx").on(table.roomId),
  index("participants_left_at_idx").on(table.leftAt),
  index("participants_room_active_idx").on(table.roomId, table.leftAt),
]);

/**
 * @deprecated Dead table: sessions are participant-row based
 * (participants.session_secret_hash); nothing reads or writes room_sessions.
 * Kept (not dropped) because dropping is destructive and existing
 * deployments have the table; rows cascade away with their room/participant.
 * Do not build new features on it.
 */
export const roomSessions = pgTable("room_sessions", {
  id: varchar("id", { length: 64 }).primaryKey(),
  roomId: varchar("room_id", { length: 64 }).notNull().references(() => rooms.id, { onDelete: "cascade" }),
  participantId: varchar("participant_id", { length: 64 }).notNull().references(() => participants.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("sessions_participant_idx").on(table.participantId),
]);

export const rateLimitBuckets = pgTable("rate_limit_buckets", {
  key: varchar("key", { length: 64 }).primaryKey(),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
  hitCount: integer("hit_count").notNull(),
}, (table) => [index("rate_limit_window_idx").on(table.windowStartedAt)]);

export const mediaQueueItems = pgTable("media_queue_items", {
  id: varchar("id", { length: 64 }).primaryKey(),
  // FK to rooms(room_code): queue rows die with their room instead of
  // orphaning forever (and a reused code cannot inherit an old queue).
  roomCode: varchar("room_code", { length: 32 }).notNull().references(() => rooms.roomCode, { onDelete: "cascade" }),
  sourceType: varchar("source_type", { length: 16 }).notNull(),
  sourceUrl: varchar("source_url", { length: 2048 }).notNull(),
  title: varchar("title", { length: 200 }).notNull(),
  ownerParticipantId: varchar("owner_participant_id", { length: 64 }).notNull().references(() => participants.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("media_queue_room_position_idx").on(table.roomCode, table.position),
  uniqueIndex("media_queue_room_item_idx").on(table.roomCode, table.id),
  check("media_queue_items_source_type_check", sql`${table.sourceType} IN ('youtube', 'spotify', 'soundcloud', 'direct')`),
]);

export const mediaPlaybackStates = pgTable("media_playback_states", {
  roomCode: varchar("room_code", { length: 32 }).primaryKey().references(() => rooms.roomCode, { onDelete: "cascade" }),
  currentItemId: varchar("current_item_id", { length: 64 }).references(() => mediaQueueItems.id, { onDelete: "set null" }),
  playbackState: varchar("playback_state", { length: 16 }).notNull().default("paused"),
  positionSeconds: doublePrecision("position_seconds").notNull().default(0),
  playbackStartedAt: timestamp("playback_started_at", { withTimezone: true }),
  playbackRate: doublePrecision("playback_rate").notNull().default(1),
  version: integer("version").notNull().default(0),
  updatedBy: varchar("updated_by", { length: 64 }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("media_playback_current_idx").on(table.currentItemId),
  check("media_playback_states_playback_state_check", sql`${table.playbackState} IN ('playing', 'paused')`),
]);
