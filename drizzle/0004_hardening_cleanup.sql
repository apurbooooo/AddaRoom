-- AddaRoom hardening migration (additive + idempotent).
-- Safe to run on databases that already applied 0000-0003, and on ones
-- where the media-queue tables were created by runtime DDL instead.
-- NOTE: drizzle/meta/_journal.json previously had no entry for
-- 0003_media_queue.sql; this file therefore re-creates the media tables
-- IF NOT EXISTS so applying it alone is sufficient.

CREATE TABLE IF NOT EXISTS "media_queue_items" (
  "id" varchar(64) PRIMARY KEY NOT NULL,
  "room_code" varchar(32) NOT NULL,
  "source_type" varchar(16) NOT NULL,
  "source_url" varchar(2048) NOT NULL,
  "title" varchar(200) NOT NULL,
  "owner_participant_id" varchar(64) NOT NULL REFERENCES "participants"("id") ON DELETE cascade,
  "position" integer NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "media_playback_states" (
  "room_code" varchar(32) PRIMARY KEY NOT NULL,
  "current_item_id" varchar(64),
  "playback_state" varchar(16) DEFAULT 'paused' NOT NULL,
  "position_seconds" double precision DEFAULT 0 NOT NULL,
  "playback_started_at" timestamp with time zone,
  "playback_rate" double precision DEFAULT 1 NOT NULL,
  "version" integer DEFAULT 0 NOT NULL,
  "updated_by" varchar(64) NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Remove orphaned queue rows before adding FKs (rooms deleted/expired
-- before these constraints existed; a reused code must not inherit them).
DELETE FROM "media_queue_items" WHERE "room_code" NOT IN (SELECT "room_code" FROM "rooms");
--> statement-breakpoint
DELETE FROM "media_playback_states" WHERE "room_code" NOT IN (SELECT "room_code" FROM "rooms");
--> statement-breakpoint
UPDATE "media_playback_states" SET "current_item_id" = NULL
WHERE "current_item_id" IS NOT NULL
  AND "current_item_id" NOT IN (SELECT "id" FROM "media_queue_items");
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_queue_items_room_code_rooms_room_code_fk') THEN
    ALTER TABLE "media_queue_items"
      ADD CONSTRAINT "media_queue_items_room_code_rooms_room_code_fk"
      FOREIGN KEY ("room_code") REFERENCES "rooms"("room_code") ON DELETE cascade;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_playback_states_room_code_rooms_room_code_fk') THEN
    ALTER TABLE "media_playback_states"
      ADD CONSTRAINT "media_playback_states_room_code_rooms_room_code_fk"
      FOREIGN KEY ("room_code") REFERENCES "rooms"("room_code") ON DELETE cascade;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_playback_states_current_item_id_media_queue_items_id_fk') THEN
    ALTER TABLE "media_playback_states"
      ADD CONSTRAINT "media_playback_states_current_item_id_media_queue_items_id_fk"
      FOREIGN KEY ("current_item_id") REFERENCES "media_queue_items"("id") ON DELETE set null;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rooms_expires_at_idx" ON "rooms" USING btree ("expires_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "participants_room_active_idx" ON "participants" USING btree ("room_id", "left_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_queue_room_position_idx" ON "media_queue_items" USING btree ("room_code", "position");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "media_queue_room_item_idx" ON "media_queue_items" USING btree ("room_code", "id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_playback_current_idx" ON "media_playback_states" USING btree ("current_item_id");
--> statement-breakpoint
-- Defense in depth for Supabase/PostgREST: enable RLS with NO policies,
-- which denies the anon/authenticated roles entirely. The app connects
-- with the database owner/service role and is unaffected.
ALTER TABLE "rooms" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "participants" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "room_sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "rate_limit_buckets" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "media_queue_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "media_playback_states" ENABLE ROW LEVEL SECURITY;
