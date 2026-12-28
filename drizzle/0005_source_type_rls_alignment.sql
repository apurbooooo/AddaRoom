-- AddaRoom alignment migration (additive + idempotent).
-- Fixes drift between the three schema paths (drizzle migrations,
-- supabase/schema.sql, runtime ensureSchema DDL):
-- - media_queue_items.source_type CHECK covered only youtube/direct in
--   schema.sql, rejecting Spotify/SoundCloud inserts on that path.
-- - Media tables created by runtime DDL could lack FKs and RLS.
-- Safe on databases that already applied 0000-0004 and on ones where the
-- media tables came from runtime DDL. The journal now also lists
-- 0003_media_queue (previously missing, so it never ran); databases that
-- already applied 0004 skip it by timestamp and 0004 re-created its tables.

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
  -- Replace a legacy source_type CHECK (youtube/direct only) if present.
  IF EXISTS (SELECT 1 FROM pg_constraint
      WHERE conname = 'media_queue_items_source_type_check'
        AND pg_get_constraintdef(oid) NOT LIKE '%spotify%') THEN
    ALTER TABLE "media_queue_items"
      DROP CONSTRAINT "media_queue_items_source_type_check";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_queue_items_source_type_check') THEN
    ALTER TABLE "media_queue_items"
      ADD CONSTRAINT "media_queue_items_source_type_check"
      CHECK ("source_type" IN ('youtube', 'spotify', 'soundcloud', 'direct'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_playback_states_playback_state_check') THEN
    ALTER TABLE "media_playback_states"
      ADD CONSTRAINT "media_playback_states_playback_state_check"
      CHECK ("playback_state" IN ('playing', 'paused'));
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_queue_room_position_idx" ON "media_queue_items" USING btree ("room_code", "position");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "media_queue_room_item_idx" ON "media_queue_items" USING btree ("room_code", "id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_playback_current_idx" ON "media_playback_states" USING btree ("current_item_id");
--> statement-breakpoint
-- RLS with NO policies denies anon/authenticated (PostgREST) entirely;
-- the app connects as owner/service role and bypasses it.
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
