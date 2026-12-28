import { z } from "zod";
import { AVATAR_CATALOG, DEFAULT_AVATAR_ID } from "@/lib/avatar-catalog";

const avatarIds = new Set(AVATAR_CATALOG.map((avatar) => avatar.id));
const legacyAvatarIds = new Set(["👑", "👋"]);

/**
 * Accept the legacy emoji values that may still be submitted by older clients,
 * but persist a catalog ID so new room data has one consistent representation.
 */
const avatarSchema = z.string().trim().max(64).refine(
  (value) => avatarIds.has(value) || legacyAvatarIds.has(value),
  "Choose an avatar from the gallery",
).transform((value) => legacyAvatarIds.has(value) ? DEFAULT_AVATAR_ID : value);

// Control characters and bidi-override characters enable display spoofing in
// names/titles; reject them everywhere user-visible text is accepted.
const UNSAFE_TEXT = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/;
const safeText = (schema: z.ZodString) =>
  schema.refine((value) => !UNSAFE_TEXT.test(value), "Text contains unsupported characters");

const titleSchema = safeText(z.string().trim().min(2, "Room title must be at least 2 characters").max(60, "Room title too long"));
const displayNameSchema = (label: string) =>
  safeText(z.string().trim().min(1, `${label} is required`).max(30, "Name too long"));

// Every schema is .strict(): unknown keys are rejected rather than ignored.
export const createRoomSchema = z.object({
  title: titleSchema,
  capacity: z.union([z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6)]),
  hostName: displayNameSchema("Name"),
  avatar: avatarSchema.optional().default(DEFAULT_AVATAR_ID),
}).strict();

export const joinRoomSchema = z.object({
  displayName: displayNameSchema("Display name"),
  avatar: avatarSchema.optional().default(DEFAULT_AVATAR_ID),
}).strict();

const authFields = {
  participantId: z.string().min(1).max(64),
  sessionSecret: z.string().min(1).max(128),
};

export const sessionAuthSchema = z.object({ ...authFields }).strict();

export const lockRoomSchema = z.object({
  ...authFields,
  locked: z.boolean(),
}).strict();

export const updateTitleSchema = z.object({
  ...authFields,
  title: titleSchema,
}).strict();

export const moderateRoomSchema = z.object({
  ...authFields,
  action: z.enum(["kick", "mute", "transfer_host", "toggle_screen_share"]),
  targetParticipantId: z.string().min(1).max(64),
  canScreenShare: z.boolean().optional(),
  muted: z.boolean().optional(),
}).strict().refine((data) => data.action !== "mute" || typeof data.muted === "boolean", {
  message: "Mute action requires an explicit muted value",
  path: ["muted"],
}).refine((data) => data.action !== "toggle_screen_share" || typeof data.canScreenShare === "boolean", {
  // Default-deny: omitting canScreenShare must never grant screen share.
  message: "Screen-share action requires an explicit canScreenShare value",
  path: ["canScreenShare"],
});

/**
 * Room passwords: minimum 4 characters after trimming when SETTING a new
 * password (empty/absent/null removes it). Verification deliberately has no
 * minimum so passwords set before this rule (even 1 character) still work.
 * Setting is capped at 72 UTF-8 BYTES (not just 50 chars): bcrypt silently
 * truncates beyond 72 bytes, so two different multibyte passwords sharing a
 * 72-byte prefix would otherwise collide. Joining keeps the 50-char cap
 * without the byte rule so a legacy over-long password still verifies
 * (trimmed on both sides, consistently).
 */
export const MIN_ROOM_PASSWORD_LENGTH = 4;
export const MAX_ROOM_PASSWORD_BYTES = 72;

export const setRoomPasswordSchema = z.object({
  ...authFields,
  password: z.string().max(50).nullable().optional(),
}).strict().refine(
  (data) => {
    if (data.password === undefined || data.password === null) return true;
    const trimmed = data.password.trim();
    return trimmed.length === 0 || trimmed.length >= MIN_ROOM_PASSWORD_LENGTH;
  },
  {
    message: `Room password must be at least ${MIN_ROOM_PASSWORD_LENGTH} characters`,
    path: ["password"],
  },
).refine(
  (data) => {
    if (!data.password) return true;
    return new TextEncoder().encode(data.password.trim()).byteLength
      <= MAX_ROOM_PASSWORD_BYTES;
  },
  {
    message: "Room password is too long (72 bytes maximum; multibyte characters count for more)",
    path: ["password"],
  },
);

export const joinRoomWithPasswordSchema = z.object({
  displayName: displayNameSchema("Display name"),
  avatar: avatarSchema.optional().default(DEFAULT_AVATAR_ID),
  // No minimum on join: legacy short passwords must keep verifying.
  password: z.string().max(50).optional(),
}).strict();

export const mediaQueueAddSchema = z.object({
  ...authFields,
  action: z.literal("add"),
  sourceType: z.enum(["youtube", "spotify", "soundcloud", "direct"]),
  sourceUrl: z.string().trim().min(1).max(2048),
  title: safeText(z.string().trim().min(1).max(200)),
}).strict();

export const mediaQueuePlaybackSchema = z.object({
  ...authFields,
  action: z.enum(["play", "pause", "seek", "restart", "ended"]),
  currentItemId: z.string().min(1).max(64).nullable().optional(),
  positionSeconds: z.number().finite().min(0).max(24 * 60 * 60),
  playbackRate: z.number().finite().min(0.5).max(2).optional(),
  // Required: optimistic concurrency is not optional. Omitting it used to
  // mean silent last-write-wins between participants.
  expectedVersion: z.number().int().min(0),
}).strict();

export const movieStreamSchema = z.object({
  ...authFields,
  action: z.enum(["create", "stop", "status"]),
}).strict();
