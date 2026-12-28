-- ==============================================================================
-- AddaRoom — Supabase / PostgreSQL Initial Schema
-- Run this in the Supabase Dashboard -> SQL Editor (or via psql)
-- ==============================================================================

-- 1. Rooms Table
CREATE TABLE IF NOT EXISTS "rooms" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"room_code" varchar(32) NOT NULL UNIQUE,
	"title" varchar(120) NOT NULL,
	"capacity" integer DEFAULT 6 NOT NULL,
	"status" varchar(24) DEFAULT 'active' NOT NULL,
	"host_participant_id" varchar(64),
	"room_password_hash" varchar(128),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"settings" jsonb DEFAULT '{"allowScreenShare":true,"allowChat":true}'::jsonb
);

-- 2. Participants Table
CREATE TABLE IF NOT EXISTS "participants" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"room_id" varchar(64) NOT NULL REFERENCES "rooms"("id") ON DELETE CASCADE,
	"display_name" varchar(50) NOT NULL,
	"avatar" varchar(64) DEFAULT '👋' NOT NULL,
	"role" varchar(24) DEFAULT 'member' NOT NULL,
	"session_secret_hash" varchar(128) NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"left_at" timestamp with time zone,
	"can_screen_share" boolean DEFAULT true NOT NULL,
	"is_muted_by_host" boolean DEFAULT false NOT NULL
);

-- 3. Room Sessions Table (DEPRECATED: unused by the app; kept for
-- compatibility, rows cascade away with their room/participant)
CREATE TABLE IF NOT EXISTS "room_sessions" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"room_id" varchar(64) NOT NULL REFERENCES "rooms"("id") ON DELETE CASCADE,
	"participant_id" varchar(64) NOT NULL REFERENCES "participants"("id") ON DELETE CASCADE,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

-- 4. Rate Limiting Buckets Table
CREATE TABLE IF NOT EXISTS "rate_limit_buckets" (
	"key" varchar(64) PRIMARY KEY NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"hit_count" integer NOT NULL
);

-- Indexes for lightning fast queries
CREATE INDEX IF NOT EXISTS "rooms_code_idx" ON "rooms"("room_code");
CREATE INDEX IF NOT EXISTS "rooms_status_idx" ON "rooms"("status");
CREATE INDEX IF NOT EXISTS "participants_room_id_idx" ON "participants"("room_id");
CREATE INDEX IF NOT EXISTS "participants_left_at_idx" ON "participants"("left_at");
CREATE INDEX IF NOT EXISTS "sessions_participant_idx" ON "room_sessions"("participant_id");
CREATE INDEX IF NOT EXISTS "rate_limit_window_idx" ON "rate_limit_buckets"("window_started_at");


-- Persistent AddaRoom media queue. Video bytes are never stored here.
CREATE TABLE IF NOT EXISTS "media_queue_items" (
  "id" varchar(64) PRIMARY KEY NOT NULL,
  "room_code" varchar(32) NOT NULL REFERENCES "rooms"("room_code") ON DELETE CASCADE,
  "source_type" varchar(16) NOT NULL CHECK ("source_type" IN ('youtube', 'spotify', 'soundcloud', 'direct')),
  "source_url" varchar(2048) NOT NULL,
  "title" varchar(200) NOT NULL,
  "owner_participant_id" varchar(64) NOT NULL REFERENCES "participants"("id") ON DELETE CASCADE,
  "position" integer NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "media_queue_room_position_idx" ON "media_queue_items"("room_code", "position");
CREATE UNIQUE INDEX IF NOT EXISTS "media_queue_room_item_idx" ON "media_queue_items"("room_code", "id");
CREATE TABLE IF NOT EXISTS "media_playback_states" (
  "room_code" varchar(32) PRIMARY KEY NOT NULL REFERENCES "rooms"("room_code") ON DELETE CASCADE,
  "current_item_id" varchar(64) REFERENCES "media_queue_items"("id") ON DELETE SET NULL,
  "playback_state" varchar(16) DEFAULT 'paused' NOT NULL CHECK ("playback_state" IN ('playing', 'paused')),
  "position_seconds" double precision DEFAULT 0 NOT NULL,
  "playback_started_at" timestamptz,
  "playback_rate" double precision DEFAULT 1 NOT NULL,
  "version" integer DEFAULT 0 NOT NULL,
  "updated_by" varchar(64) NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "media_playback_current_idx" ON "media_playback_states"("current_item_id");

-- Expiry/active-participant indexes (cleanup + join checks)
CREATE INDEX IF NOT EXISTS "rooms_expires_at_idx" ON "rooms"("expires_at");
CREATE INDEX IF NOT EXISTS "participants_room_active_idx" ON "participants"("room_id", "left_at");

-- For databases created before the media-queue FKs existed: remove orphans,
-- then add the constraints if missing. (No-ops on a fresh install above.)
DELETE FROM "media_queue_items" WHERE "room_code" NOT IN (SELECT "room_code" FROM "rooms");
DELETE FROM "media_playback_states" WHERE "room_code" NOT IN (SELECT "room_code" FROM "rooms");
UPDATE "media_playback_states" SET "current_item_id" = NULL
WHERE "current_item_id" IS NOT NULL
  AND "current_item_id" NOT IN (SELECT "id" FROM "media_queue_items");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_queue_items_room_code_rooms_room_code_fk') THEN
    ALTER TABLE "media_queue_items"
      ADD CONSTRAINT "media_queue_items_room_code_rooms_room_code_fk"
      FOREIGN KEY ("room_code") REFERENCES "rooms"("room_code") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_playback_states_room_code_rooms_room_code_fk') THEN
    ALTER TABLE "media_playback_states"
      ADD CONSTRAINT "media_playback_states_room_code_rooms_room_code_fk"
      FOREIGN KEY ("room_code") REFERENCES "rooms"("room_code") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_playback_states_current_item_id_media_queue_items_id_fk') THEN
    ALTER TABLE "media_playback_states"
      ADD CONSTRAINT "media_playback_states_current_item_id_media_queue_items_id_fk"
      FOREIGN KEY ("current_item_id") REFERENCES "media_queue_items"("id") ON DELETE SET NULL;
  END IF;
END $$;

-- For databases created with the old source_type CHECK (youtube/direct
-- only, which rejected Spotify/SoundCloud inserts): replace it.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint
      WHERE conname = 'media_queue_items_source_type_check'
        AND pg_get_constraintdef(oid) NOT LIKE '%spotify%') THEN
    ALTER TABLE "media_queue_items"
      DROP CONSTRAINT "media_queue_items_source_type_check";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conname = 'media_queue_items_source_type_check') THEN
    ALTER TABLE "media_queue_items"
      ADD CONSTRAINT "media_queue_items_source_type_check"
      CHECK ("source_type" IN ('youtube', 'spotify', 'soundcloud', 'direct'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conname = 'media_playback_states_playback_state_check') THEN
    ALTER TABLE "media_playback_states"
      ADD CONSTRAINT "media_playback_states_playback_state_check"
      CHECK ("playback_state" IN ('playing', 'paused'));
  END IF;
END $$;

-- Row Level Security: enabled with NO policies = deny anon/authenticated
-- (PostgREST) access entirely. The app connects as the database owner /
-- service role, which bypasses RLS, so this is pure defense in depth if an
-- anon key is ever exposed.
ALTER TABLE "rooms" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "participants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "room_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rate_limit_buckets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "media_queue_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "media_playback_states" ENABLE ROW LEVEL SECURITY;
