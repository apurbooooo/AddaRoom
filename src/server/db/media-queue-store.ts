import postgres from "postgres";
import { generateSecureId } from "@/lib/crypto";
import { extractYouTubeVideoId, parseSoundCloudUrl, parseSpotifyUrl, validateDirectMediaUrl } from "@/lib/media-source-validation";
import {
  applyTransactionTimeouts,
  postgresClientOptions,
  runStoreOperationWithDeadline,
} from "./postgres-options";
import { postgresConnectionUrl } from "./postgres-url";

export type QueueSourceType = "youtube" | "spotify" | "soundcloud" | "direct";
export type PlaybackState = "playing" | "paused";

export interface QueueItemRecord {
  id: string;
  roomCode: string;
  sourceType: QueueSourceType;
  sourceUrl: string;
  title: string;
  ownerParticipantId: string;
  position: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface PlaybackRecord {
  roomCode: string;
  currentItemId: string | null;
  playbackState: PlaybackState;
  positionSeconds: number;
  playbackStartedAt: Date | null;
  playbackRate: number;
  version: number;
  updatedBy: string;
  updatedAt: Date;
}

export interface QueueSnapshot {
  items: QueueItemRecord[];
  playback: PlaybackRecord | null;
}

export const MAX_QUEUE_ITEMS_PER_ROOM = 100;

export class StalePlaybackVersionError extends Error {
  constructor() {
    super("Playback state is stale; refresh the room queue and retry.");
    this.name = "StalePlaybackVersionError";
  }
}

export class QueueItemNotFoundError extends Error {
  constructor() {
    super("Media queue item not found.");
    this.name = "QueueItemNotFoundError";
  }
}

export class QueueFullError extends Error {
  constructor() {
    super(`Media queue is full (max ${MAX_QUEUE_ITEMS_PER_ROOM} items per room).`);
    this.name = "QueueFullError";
  }
}

/** User-facing validation failure; its message is safe to return. */
export class InvalidMediaSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidMediaSourceError";
  }
}

function validateSource(sourceType: QueueSourceType, sourceUrl: string): string {
  if (sourceType === "youtube") {
    const id = extractYouTubeVideoId(sourceUrl);
    if (!id) throw new InvalidMediaSourceError("Unsupported or invalid YouTube URL.");
    return `https://www.youtube.com/watch?v=${id}`;
  }
  if (sourceType === "spotify") {
    const spotify = parseSpotifyUrl(sourceUrl);
    if (!spotify) throw new InvalidMediaSourceError("Unsupported or invalid Spotify URL. Paste an open.spotify.com track, album, playlist, episode, show, or artist link.");
    return spotify.canonicalUrl;
  }
  if (sourceType === "soundcloud") {
    const soundcloud = parseSoundCloudUrl(sourceUrl);
    if (!soundcloud) throw new InvalidMediaSourceError("Unsupported or invalid SoundCloud URL. Paste a soundcloud.com track or set link.");
    return soundcloud.canonicalUrl;
  }
  const result = validateDirectMediaUrl(sourceUrl);
  if (!result.ok) throw new InvalidMediaSourceError(result.reason);
  return result.url;
}

export interface AddItemInput {
  roomCode: string;
  sourceType: QueueSourceType;
  sourceUrl: string;
  title: string;
  ownerParticipantId: string;
}

export interface UpdatePlaybackInput {
  roomCode: string;
  participantId: string;
  currentItemId: string | null;
  playbackState: PlaybackState;
  positionSeconds: number;
  playbackRate?: number;
  /** Required optimistic-concurrency guard. */
  expectedVersion: number;
}

class MemoryMediaQueueStore {
  private items = new Map<string, QueueItemRecord>();
  private playback = new Map<string, PlaybackRecord>();

  private roomItems(roomCode: string): QueueItemRecord[] {
    return [...this.items.values()]
      .filter((item) => item.roomCode === roomCode)
      .sort((a, b) => a.position - b.position);
  }

  async getSnapshot(roomCode: string): Promise<QueueSnapshot> {
    return { items: this.roomItems(roomCode), playback: this.playback.get(roomCode) ?? null };
  }

  async addItem(input: AddItemInput): Promise<QueueItemRecord> {
    // No awaits: check + insert in one synchronous turn (no position race).
    const sourceUrl = validateSource(input.sourceType, input.sourceUrl);
    const existing = this.roomItems(input.roomCode);
    if (existing.length >= MAX_QUEUE_ITEMS_PER_ROOM) throw new QueueFullError();
    const now = new Date();
    const item: QueueItemRecord = {
      id: generateSecureId("media"),
      roomCode: input.roomCode,
      sourceType: input.sourceType,
      sourceUrl,
      title: input.title.trim(),
      ownerParticipantId: input.ownerParticipantId,
      position: existing.length,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(item.id, item);
    const state = this.playback.get(input.roomCode);
    if (!state) {
      this.playback.set(input.roomCode, {
        roomCode: input.roomCode, currentItemId: item.id, playbackState: "paused",
        positionSeconds: 0, playbackStartedAt: null, playbackRate: 1, version: 0,
        updatedBy: input.ownerParticipantId, updatedAt: now,
      });
    } else if (state.currentItemId === null) {
      // Queue was empty / nothing current: the new item becomes current.
      // Otherwise adding an item never hijacks current playback.
      state.currentItemId = item.id;
      state.positionSeconds = 0;
      state.playbackState = "paused";
      state.playbackStartedAt = null;
      state.version += 1;
      state.updatedBy = input.ownerParticipantId;
      state.updatedAt = now;
    }
    return item;
  }

  async removeItem(roomCode: string, itemId: string): Promise<void> {
    const item = this.items.get(itemId);
    if (!item || item.roomCode !== roomCode) throw new QueueItemNotFoundError();
    this.items.delete(itemId);
    const remaining = this.roomItems(roomCode);
    remaining.forEach((x, i) => { x.position = i; });
    const state = this.playback.get(roomCode);
    if (state?.currentItemId === itemId) {
      state.currentItemId = remaining[0]?.id ?? null;
      state.positionSeconds = 0;
      state.playbackState = "paused";
      state.playbackStartedAt = null;
      state.version += 1;
      state.updatedAt = new Date();
    }
  }

  async updatePlayback(input: UpdatePlaybackInput): Promise<PlaybackRecord> {
    const current = this.playback.get(input.roomCode);
    if ((current?.version ?? 0) !== input.expectedVersion) throw new StalePlaybackVersionError();
    const now = new Date();
    const next: PlaybackRecord = {
      roomCode: input.roomCode,
      currentItemId: input.currentItemId,
      playbackState: input.playbackState,
      positionSeconds: Math.max(0, input.positionSeconds),
      playbackStartedAt: input.playbackState === "playing" ? now : null,
      playbackRate: input.playbackRate ?? current?.playbackRate ?? 1,
      version: (current?.version ?? 0) + 1,
      updatedBy: input.participantId,
      updatedAt: now,
    };
    this.playback.set(input.roomCode, next);
    return next;
  }

  async purgeRooms(roomCodes: string[]): Promise<void> {
    const codes = new Set(roomCodes);
    for (const item of [...this.items.values()]) {
      if (codes.has(item.roomCode)) this.items.delete(item.id);
    }
    for (const code of codes) this.playback.delete(code);
  }
}

const ITEM_COLUMNS = `id, room_code as "roomCode", source_type as "sourceType", source_url as "sourceUrl",
  title, owner_participant_id as "ownerParticipantId", position,
  created_at as "createdAt", updated_at as "updatedAt"`;
const PLAYBACK_COLUMNS = `room_code as "roomCode", current_item_id as "currentItemId",
  playback_state as "playbackState", position_seconds as "positionSeconds",
  playback_started_at as "playbackStartedAt", playback_rate as "playbackRate",
  version, updated_by as "updatedBy", updated_at as "updatedAt"`;

export class MediaQueueStore {
  private sql: postgres.Sql | null;
  private memory = new MemoryMediaQueueStore();
  private ready: Promise<void> | null = null;

  constructor(databaseUrl = process.env.DATABASE_URL) {
    if (databaseUrl?.startsWith("postgres")) {
      this.sql = postgres(postgresConnectionUrl(databaseUrl), postgresClientOptions(databaseUrl, process.env.VERCEL ? 1 : 5));
    } else if (process.env.NODE_ENV === "production") {
      // No silent in-memory fallback in production (the room store already
      // hard-fails; the queue previously diverged per-instance).
      throw new Error("DATABASE_URL must point to PostgreSQL in production; in-memory media queue is development/test only");
    } else {
      this.sql = null;
    }
  }

  /** True when backed by Postgres (false = dev/test in-memory). */
  get usesPostgres(): boolean {
    return this.sql !== null;
  }

  /** Close the pool (used when recycling after a wedged-operation timeout). */
  dispose(): void {
    if (this.sql) void this.sql.end({ timeout: 1 }).catch(() => {});
  }

  private async ensureSchema(): Promise<void> {
    if (!this.sql) return;
    if (!this.ready) {
      this.ready = (async () => {
        try {
          await this.sql!.unsafe(`
            CREATE TABLE IF NOT EXISTS media_queue_items (
              id varchar(64) PRIMARY KEY NOT NULL,
              room_code varchar(32) NOT NULL,
              source_type varchar(16) NOT NULL
                CHECK (source_type IN ('youtube', 'spotify', 'soundcloud', 'direct')),
              source_url varchar(2048) NOT NULL,
              title varchar(200) NOT NULL,
              owner_participant_id varchar(64) NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
              position integer NOT NULL,
              created_at timestamptz NOT NULL DEFAULT now(),
              updated_at timestamptz NOT NULL DEFAULT now()
            );
            CREATE INDEX IF NOT EXISTS media_queue_room_position_idx ON media_queue_items(room_code, position);
            CREATE UNIQUE INDEX IF NOT EXISTS media_queue_room_item_idx ON media_queue_items(room_code, id);
            CREATE TABLE IF NOT EXISTS media_playback_states (
              room_code varchar(32) PRIMARY KEY NOT NULL,
              current_item_id varchar(64),
              playback_state varchar(16) NOT NULL DEFAULT 'paused'
                CHECK (playback_state IN ('playing', 'paused')),
              position_seconds double precision NOT NULL DEFAULT 0,
              playback_started_at timestamptz,
              playback_rate double precision NOT NULL DEFAULT 1,
              version integer NOT NULL DEFAULT 0,
              updated_by varchar(64) NOT NULL,
              updated_at timestamptz NOT NULL DEFAULT now()
            );
            CREATE INDEX IF NOT EXISTS media_playback_current_idx ON media_playback_states(current_item_id);
            -- Align runtime-created tables with the migrations (0004/0005):
            -- FKs so queue rows die with their room (a reused code cannot
            -- inherit an old queue), source_type CHECK covering all four
            -- source types, and RLS (no policies = deny anon/authenticated;
            -- the app owner/service role bypasses it). Tables created by an
            -- older runtime DDL have none of these, so add them if missing.
            -- Orphans are removed first or the FK adds would fail.
            DO $$ BEGIN
              IF to_regclass('public.rooms') IS NOT NULL THEN
                DELETE FROM media_queue_items
                  WHERE room_code NOT IN (SELECT room_code FROM rooms);
                DELETE FROM media_playback_states
                  WHERE room_code NOT IN (SELECT room_code FROM rooms);
                UPDATE media_playback_states SET current_item_id = NULL
                  WHERE current_item_id IS NOT NULL
                    AND current_item_id NOT IN (SELECT id FROM media_queue_items);
                IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'media_queue_items_room_code_rooms_room_code_fk') THEN
                  ALTER TABLE media_queue_items
                    ADD CONSTRAINT media_queue_items_room_code_rooms_room_code_fk
                    FOREIGN KEY (room_code) REFERENCES rooms(room_code) ON DELETE CASCADE;
                END IF;
                IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'media_playback_states_room_code_rooms_room_code_fk') THEN
                  ALTER TABLE media_playback_states
                    ADD CONSTRAINT media_playback_states_room_code_rooms_room_code_fk
                    FOREIGN KEY (room_code) REFERENCES rooms(room_code) ON DELETE CASCADE;
                END IF;
                IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'media_playback_states_current_item_id_media_queue_items_id_fk') THEN
                  ALTER TABLE media_playback_states
                    ADD CONSTRAINT media_playback_states_current_item_id_media_queue_items_id_fk
                    FOREIGN KEY (current_item_id) REFERENCES media_queue_items(id) ON DELETE SET NULL;
                END IF;
              END IF;
              -- Replace a legacy source_type CHECK (youtube/direct only,
              -- which rejected Spotify/SoundCloud inserts) if present.
              IF EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'media_queue_items_source_type_check'
                    AND pg_get_constraintdef(oid) NOT LIKE '%spotify%') THEN
                ALTER TABLE media_queue_items
                  DROP CONSTRAINT media_queue_items_source_type_check;
              END IF;
              IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'media_queue_items_source_type_check') THEN
                ALTER TABLE media_queue_items
                  ADD CONSTRAINT media_queue_items_source_type_check
                  CHECK (source_type IN ('youtube', 'spotify', 'soundcloud', 'direct'));
              END IF;
            END $$;
            ALTER TABLE media_queue_items ENABLE ROW LEVEL SECURITY;
            ALTER TABLE media_playback_states ENABLE ROW LEVEL SECURITY;
          `);
        } catch (err) {
          // Proceed only if the tables already exist (DDL-denied app role on
          // a migrated DB); otherwise propagate and allow a later retry
          // instead of caching the failure forever.
          try {
            await this.sql!.unsafe(
              `SELECT 1 FROM media_queue_items LIMIT 0; SELECT 1 FROM media_playback_states LIMIT 0;`,
            );
            console.warn("[MediaQueueStore] ensureSchema DDL failed but tables exist; continuing.");
          } catch {
            this.ready = null;
            throw err;
          }
        }
      })();
    }
    await this.ready;
  }

  async getSnapshot(roomCode: string): Promise<QueueSnapshot> {
    if (!this.sql) return this.memory.getSnapshot(roomCode);
    await this.ensureSchema();
    const items = await this.sql.unsafe(
      `SELECT ${ITEM_COLUMNS} FROM media_queue_items WHERE room_code = $1 ORDER BY position ASC, created_at ASC`,
      [roomCode],
    );
    const [playback] = await this.sql.unsafe(
      `SELECT ${PLAYBACK_COLUMNS} FROM media_playback_states WHERE room_code = $1`,
      [roomCode],
    );
    return {
      items: items as unknown as QueueItemRecord[],
      playback: (playback as unknown as PlaybackRecord | undefined) ?? null,
    };
  }

  async addItem(input: AddItemInput): Promise<QueueItemRecord> {
    if (!this.sql) return this.memory.addItem(input);
    await this.ensureSchema();
    const sourceUrl = validateSource(input.sourceType, input.sourceUrl);
    const sql = this.sql;
    return sql.begin(async (tx) => {
      await applyTransactionTimeouts((statement) => tx.unsafe(statement));
      await tx`SELECT pg_advisory_xact_lock(hashtext(${input.roomCode}))`;
      const [count] = await tx`
        SELECT count(*)::int AS count, COALESCE(MAX(position), -1) + 1 AS position
        FROM media_queue_items WHERE room_code = ${input.roomCode}`;
      if (Number(count.count) >= MAX_QUEUE_ITEMS_PER_ROOM) throw new QueueFullError();
      const now = new Date();
      const id = generateSecureId("media");
      const [item] = await tx.unsafe(
        `INSERT INTO media_queue_items
          (id, room_code, source_type, source_url, title, owner_participant_id, position, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING ${ITEM_COLUMNS}`,
        [id, input.roomCode, input.sourceType, sourceUrl, input.title.trim(),
         input.ownerParticipantId, Number(count.position), now, now],
      );
      // Become current only when nothing is current; never hijack playback.
      await tx`
        INSERT INTO media_playback_states (room_code, current_item_id, updated_by)
        VALUES (${input.roomCode}, ${id}, ${input.ownerParticipantId})
        ON CONFLICT (room_code) DO UPDATE
          SET current_item_id = EXCLUDED.current_item_id,
              playback_state = 'paused', position_seconds = 0,
              playback_started_at = NULL, version = media_playback_states.version + 1,
              updated_by = EXCLUDED.updated_by, updated_at = now()
          WHERE media_playback_states.current_item_id IS NULL`;
      return item as unknown as QueueItemRecord;
    });
  }

  async removeItem(roomCode: string, itemId: string): Promise<void> {
    if (!this.sql) return this.memory.removeItem(roomCode, itemId);
    await this.ensureSchema();
    const sql = this.sql;
    await sql.begin(async (tx) => {
      await applyTransactionTimeouts((statement) => tx.unsafe(statement));
      const [item] = await tx`
        SELECT id FROM media_queue_items WHERE room_code = ${roomCode} AND id = ${itemId} FOR UPDATE`;
      if (!item) throw new QueueItemNotFoundError();
      await tx`DELETE FROM media_queue_items WHERE room_code = ${roomCode} AND id = ${itemId}`;
      await tx`
        WITH ranked AS (
          SELECT id, ROW_NUMBER() OVER (ORDER BY position, created_at) - 1 AS next_position
          FROM media_queue_items WHERE room_code = ${roomCode}
        )
        UPDATE media_queue_items q SET position = ranked.next_position, updated_at = now()
        FROM ranked WHERE q.id = ranked.id`;
      await tx`
        UPDATE media_playback_states
        SET current_item_id = (SELECT id FROM media_queue_items WHERE room_code = ${roomCode} ORDER BY position LIMIT 1),
            playback_state = 'paused', position_seconds = 0, playback_started_at = NULL,
            version = version + 1, updated_at = now()
        WHERE room_code = ${roomCode} AND current_item_id = ${itemId}`;
    });
  }

  async updatePlayback(input: UpdatePlaybackInput): Promise<PlaybackRecord> {
    if (!this.sql) return this.memory.updatePlayback(input);
    await this.ensureSchema();
    const sql = this.sql;
    const now = new Date();
    return sql.begin(async (tx) => {
      await applyTransactionTimeouts((statement) => tx.unsafe(statement));
      const [current] = await tx`
        SELECT version, playback_rate FROM media_playback_states
        WHERE room_code = ${input.roomCode} FOR UPDATE`;
      if (Number(current?.version ?? 0) !== input.expectedVersion) {
        throw new StalePlaybackVersionError();
      }
      const nextVersion = Number(current?.version ?? 0) + 1;
      const [row] = await tx.unsafe(
        `INSERT INTO media_playback_states
          (room_code, current_item_id, playback_state, position_seconds,
           playback_started_at, playback_rate, version, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (room_code) DO UPDATE SET
          current_item_id = EXCLUDED.current_item_id,
          playback_state = EXCLUDED.playback_state,
          position_seconds = EXCLUDED.position_seconds,
          playback_started_at = EXCLUDED.playback_started_at,
          playback_rate = EXCLUDED.playback_rate,
          version = EXCLUDED.version,
          updated_by = EXCLUDED.updated_by,
          updated_at = EXCLUDED.updated_at
         RETURNING ${PLAYBACK_COLUMNS}`,
        [input.roomCode, input.currentItemId, input.playbackState,
         Math.max(0, input.positionSeconds),
         input.playbackState === "playing" ? now : null,
         input.playbackRate ?? Number(current?.playback_rate ?? 1),
         nextVersion, input.participantId, now],
      );
      return row as unknown as PlaybackRecord;
    });
  }

  /** Delete queue/playback rows for the given (purged) room codes. */
  async purgeRooms(roomCodes: string[]): Promise<void> {
    if (roomCodes.length === 0) return;
    if (!this.sql) return this.memory.purgeRooms(roomCodes);
    await this.ensureSchema();
    await this.sql`DELETE FROM media_queue_items WHERE room_code = ANY(${roomCodes})`;
    await this.sql`DELETE FROM media_playback_states WHERE room_code = ANY(${roomCodes})`;
  }
}

declare global {
  var __adda_media_queue_store: MediaQueueStore | undefined;
}

function getMediaQueueStore(): MediaQueueStore {
  if (!globalThis.__adda_media_queue_store) {
    globalThis.__adda_media_queue_store = new MediaQueueStore();
  }
  return globalThis.__adda_media_queue_store;
}

// Lazy proxy (like roomStore) so importing this module during build does
// not construct a pool or throw on missing production config. Every async
// operation is deadline-bounded; on timeout the store is retired (fresh
// pool for later requests) and the old pool disposed only after its
// in-flight operations settle, so concurrent requests are not killed.
export const mediaQueueStore: MediaQueueStore = new Proxy({} as MediaQueueStore, {
  get(_target, property) {
    const store = getMediaQueueStore();
    const value = Reflect.get(store, property, store) as unknown;
    if (typeof value !== "function") return value;
    const method = value.bind(store) as (...args: unknown[]) => unknown;
    if (!store.usesPostgres) return method;
    return (...args: unknown[]) =>
      runStoreOperationWithDeadline(
        store,
        () => store.dispose(),
        () => {
          if (globalThis.__adda_media_queue_store === store) {
            globalThis.__adda_media_queue_store = undefined;
          }
        },
        async () => method(...args),
      );
  },
});
