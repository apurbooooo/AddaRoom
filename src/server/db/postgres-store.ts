import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eq, and, isNull, lt, lte, ne, inArray, sql, asc } from "drizzle-orm";
import { rooms, participants, roomSessions, rateLimitBuckets } from "./schema";
import {
  IRoomStore,
  CreateRoomInput,
  JoinRoomInput,
  JoinRoomResult,
  LeaveRoomResult,
  RoomFullError,
  RoomLockedError,
  RoomEndedError,
  RoomPasswordError,
  RoomCodeCollisionError,
  DuplicateDisplayNameError,
  UnauthorizedHostError,
  LAST_SEEN_WRITE_THROTTLE_MS,
  normalizeDisplayName,
  verifyPasswordAgainstHash,
  type RateLimitResult,
} from "./room-store";
import { postgresConnectionUrl } from "./postgres-url";
import { RoomModel, ParticipantModel, RoomCapacity, RoomStatus } from "@/types";
import { generateSecureId, hashSessionSecret, verifySessionSecret } from "@/lib/crypto";
import { DEFAULT_AVATAR_ID } from "@/lib/avatar-catalog";
import {
  applyTransactionTimeouts as applySharedTransactionTimeouts,
  postgresClientOptions,
} from "./postgres-options";
import bcrypt from "bcryptjs";

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: unknown })?.code === "23505";
}

export class PostgresRoomStore implements IRoomStore {
  private db: ReturnType<typeof drizzle>;
  private client: postgres.Sql;
  private rateLimitOperations = 0;
  private ensureSchemaPromise: Promise<void> | null = null;

  constructor(databaseUrl: string) {
    this.client = postgres(postgresConnectionUrl(databaseUrl), postgresClientOptions(databaseUrl, process.env.VERCEL ? 1 : 10));
    this.db = drizzle(this.client, { schema: { rooms, participants, roomSessions, rateLimitBuckets } });
  }

  /** Close the pool (used when recycling after a wedged-operation timeout). */
  dispose(): void {
    void this.client.end({ timeout: 1 }).catch(() => {});
  }

  /**
   * Bound every statement/lock wait inside a transaction (pooler-safe):
   * two separate single-parameter SET LOCAL statements, executed
   * sequentially — never one combined statement (see postgres-options).
   */
  private async applyTransactionTimeouts(tx: {
    execute: (query: never) => Promise<unknown>;
  }): Promise<void> {
    await applySharedTransactionTimeouts((statement) =>
      tx.execute(sql.raw(statement) as never),
    );
  }

  /**
   * Idempotent runtime DDL so a fresh Supabase project works without manual
   * migration. Failures are NOT cached forever and NOT silently swallowed:
   * if DDL fails but the tables already exist (e.g. app role lacks DDL
   * rights on an already-migrated DB) we proceed; otherwise the error
   * propagates and the next call retries.
   */
  async ensureSchema(): Promise<void> {
    if (!this.ensureSchemaPromise) {
      this.ensureSchemaPromise = (async () => {
        try {
          await this.client.unsafe(`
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
            CREATE TABLE IF NOT EXISTS "room_sessions" (
              "id" varchar(64) PRIMARY KEY NOT NULL,
              "room_id" varchar(64) NOT NULL REFERENCES "rooms"("id") ON DELETE CASCADE,
              "participant_id" varchar(64) NOT NULL REFERENCES "participants"("id") ON DELETE CASCADE,
              "expires_at" timestamp with time zone NOT NULL,
              "revoked_at" timestamp with time zone,
              "created_at" timestamp with time zone DEFAULT now() NOT NULL
            );
            CREATE TABLE IF NOT EXISTS "rate_limit_buckets" (
              "key" varchar(64) PRIMARY KEY NOT NULL,
              "window_started_at" timestamp with time zone NOT NULL,
              "hit_count" integer NOT NULL
            );
            ALTER TABLE "rooms" ADD COLUMN IF NOT EXISTS "room_password_hash" varchar(128);
            ALTER TABLE "participants" ALTER COLUMN "avatar" TYPE varchar(64);
            CREATE INDEX IF NOT EXISTS "rooms_code_idx" ON "rooms" ("room_code");
            CREATE INDEX IF NOT EXISTS "rooms_status_idx" ON "rooms" ("status");
            CREATE INDEX IF NOT EXISTS "rooms_expires_at_idx" ON "rooms" ("expires_at");
            CREATE INDEX IF NOT EXISTS "participants_room_id_idx" ON "participants" ("room_id");
            CREATE INDEX IF NOT EXISTS "participants_left_at_idx" ON "participants" ("left_at");
            CREATE INDEX IF NOT EXISTS "participants_room_active_idx" ON "participants" ("room_id", "left_at");
            CREATE INDEX IF NOT EXISTS "sessions_participant_idx" ON "room_sessions" ("participant_id");
            CREATE INDEX IF NOT EXISTS "rate_limit_window_idx" ON "rate_limit_buckets" ("window_started_at");
            -- RLS with no policies denies anon/authenticated (PostgREST)
            -- access; the app connects as owner/service role and bypasses it.
            -- Runtime-created tables must match the migration (0004/0005),
            -- otherwise a fresh project silently lacks this protection.
            ALTER TABLE "rooms" ENABLE ROW LEVEL SECURITY;
            ALTER TABLE "participants" ENABLE ROW LEVEL SECURITY;
            ALTER TABLE "room_sessions" ENABLE ROW LEVEL SECURITY;
            ALTER TABLE "rate_limit_buckets" ENABLE ROW LEVEL SECURITY;
            DO $$ BEGIN
              IF to_regclass('public.media_queue_items') IS NOT NULL THEN
                EXECUTE 'ALTER TABLE "media_queue_items" ENABLE ROW LEVEL SECURITY';
              END IF;
              IF to_regclass('public.media_playback_states') IS NOT NULL THEN
                EXECUTE 'ALTER TABLE "media_playback_states" ENABLE ROW LEVEL SECURITY';
              END IF;
            END $$;
          `);
        } catch (err) {
          // DDL may be denied on an already-migrated database. Only proceed
          // if the tables we need are actually usable.
          try {
            await this.client.unsafe(
              `SELECT 1 FROM "rooms" LIMIT 0; SELECT 1 FROM "participants" LIMIT 0; SELECT 1 FROM "rate_limit_buckets" LIMIT 0;`,
            );
            console.warn("[PostgresRoomStore] ensureSchema DDL failed but tables exist; continuing.");
          } catch {
            this.ensureSchemaPromise = null; // allow retry on next call
            throw err;
          }
        }
      })();
    }
    return this.ensureSchemaPromise;
  }

  async consumeRateLimit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    await this.ensureSchema();
    const now = new Date();
    const windowExpiry = new Date(now.getTime() - windowMs);
    const nowIso = now.toISOString();
    const windowExpiryIso = windowExpiry.toISOString();

    if (++this.rateLimitOperations % 128 === 0) {
      await this.db.delete(rateLimitBuckets).where(lt(rateLimitBuckets.windowStartedAt, windowExpiry));
    }
    const [bucket] = await this.db.insert(rateLimitBuckets).values({
      key,
      windowStartedAt: now,
      hitCount: 1,
    }).onConflictDoUpdate({
      target: rateLimitBuckets.key,
      set: {
        windowStartedAt: sql`case when ${rateLimitBuckets.windowStartedAt} <= ${windowExpiryIso}::timestamptz then ${nowIso}::timestamptz else ${rateLimitBuckets.windowStartedAt} end`,
        hitCount: sql`case when ${rateLimitBuckets.windowStartedAt} <= ${windowExpiryIso}::timestamptz then 1 else ${rateLimitBuckets.hitCount} + 1 end`,
      },
    }).returning({
      hitCount: rateLimitBuckets.hitCount,
      windowStartedAt: rateLimitBuckets.windowStartedAt,
    });

    const allowed = (bucket?.hitCount ?? 1) <= limit;
    return {
      allowed,
      retryAfterSeconds: allowed || !bucket
        ? 0
        : Math.max(1, Math.ceil((bucket.windowStartedAt.getTime() + windowMs - now.getTime()) / 1000)),
    };
  }

  async peekRateLimit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    await this.ensureSchema();
    const now = new Date();
    const [bucket] = await this.db
      .select()
      .from(rateLimitBuckets)
      .where(eq(rateLimitBuckets.key, key))
      .limit(1);
    if (!bucket || now.getTime() - bucket.windowStartedAt.getTime() >= windowMs) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    const allowed = bucket.hitCount < limit;
    return {
      allowed,
      retryAfterSeconds: allowed
        ? 0
        : Math.max(1, Math.ceil((bucket.windowStartedAt.getTime() + windowMs - now.getTime()) / 1000)),
    };
  }

  /**
   * Host re-check INSIDE a transaction that already locked the room row:
   * the actor must still be the room's host and an active participant.
   * This closes the TOCTOU window between route-level auth and mutation.
   */
  private async assertActorIsHostTx(
    tx: { select: (...args: never[]) => never },
    room: { id: string; hostParticipantId: string | null },
    actorParticipantId?: string,
  ): Promise<void> {
    if (!actorParticipantId) return;
    if (room.hostParticipantId !== actorParticipantId) {
      throw new UnauthorizedHostError();
    }
    const [actor] = await (tx as unknown as typeof this.db)
      .select({ id: participants.id, role: participants.role })
      .from(participants)
      .where(and(
        eq(participants.id, actorParticipantId),
        eq(participants.roomId, room.id),
        isNull(participants.leftAt),
      ))
      .limit(1);
    if (!actor || actor.role !== "host") throw new UnauthorizedHostError();
  }

  async assertRoomHost(roomId: string, actorParticipantId: string): Promise<void> {
    await this.ensureSchema();
    await this.db.transaction(async (tx) => {
      await this.applyTransactionTimeouts(tx);
      const [room] = await tx.select().from(rooms)
        .where(eq(rooms.id, roomId)).for("update");
      if (!room) throw new Error("Room not found");
      await this.assertActorIsHostTx(tx as never, room, actorParticipantId);
    });
  }

  async createRoom(input: CreateRoomInput): Promise<{ room: RoomModel; hostParticipant: ParticipantModel }> {
    await this.ensureSchema();
    const roomId = generateSecureId("rm");
    const hostId = generateSecureId("part");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    try {
      // Transactional: a host-insert failure must not orphan a hostless room.
      return await this.db.transaction(async (tx) => {
      await this.applyTransactionTimeouts(tx);
        const [insertedRoom] = await tx.insert(rooms).values({
          id: roomId,
          roomCode: input.roomCode.toLowerCase().trim(),
          title: input.title.trim(),
          capacity: input.capacity,
          status: "active",
          hostParticipantId: hostId,
          createdAt: now,
          expiresAt,
          settings: { allowScreenShare: true, allowChat: true },
        }).returning();

        const [insertedHost] = await tx.insert(participants).values({
          id: hostId,
          roomId,
          displayName: input.hostName.trim(),
          avatar: input.hostAvatar || DEFAULT_AVATAR_ID,
          role: "host",
          sessionSecretHash: hashSessionSecret(input.sessionSecret),
          joinedAt: now,
          lastSeenAt: now,
          canScreenShare: true,
          isMutedByHost: false,
        }).returning();

        return {
          room: this.mapRoom(insertedRoom),
          hostParticipant: this.mapParticipant(insertedHost),
        };
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new RoomCodeCollisionError();
      throw err;
    }
  }

  async getRoomByCode(roomCode: string): Promise<RoomModel | null> {
    await this.ensureSchema();
    const [row] = await this.db
      .select()
      .from(rooms)
      .where(eq(rooms.roomCode, roomCode.toLowerCase().trim()))
      .limit(1);
    return row ? this.mapRoom(row) : null;
  }

  async getRoomById(roomId: string): Promise<RoomModel | null> {
    await this.ensureSchema();
    const [row] = await this.db.select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
    return row ? this.mapRoom(row) : null;
  }

  async getActiveParticipants(roomId: string): Promise<ParticipantModel[]> {
    const rows = await this.db
      .select()
      .from(participants)
      .where(and(eq(participants.roomId, roomId), isNull(participants.leftAt)))
      .orderBy(asc(participants.joinedAt));
    return rows.map((r) => this.mapParticipant(r));
  }

  async getParticipantById(participantId: string): Promise<ParticipantModel | null> {
    const [row] = await this.db
      .select()
      .from(participants)
      .where(eq(participants.id, participantId))
      .limit(1);
    return row ? this.mapParticipant(row) : null;
  }

  async getParticipantsByIds(participantIds: string[]): Promise<ParticipantModel[]> {
    if (participantIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(participants)
      .where(inArray(participants.id, [...new Set(participantIds)]));
    return rows.map((r) => this.mapParticipant(r));
  }

  async joinRoom(roomId: string, input: JoinRoomInput): Promise<JoinRoomResult> {
    await this.ensureSchema();
    // Advisory pre-checks + bcrypt OUTSIDE the transaction: bcrypt is slow
    // (~100ms+) and previously ran while holding the room-row lock,
    // serialising every join/host action behind it. The transaction below
    // re-validates everything under the lock, including that the password
    // hash did not change while bcrypt ran.
    const [preRoom] = await this.db.select().from(rooms)
      .where(eq(rooms.id, roomId)).limit(1);
    if (!preRoom) throw new Error("Room not found");
    if (preRoom.status === "ended") throw new RoomEndedError();
    if (preRoom.expiresAt.getTime() <= Date.now()) throw new RoomEndedError("Room has expired");
    if (preRoom.status === "locked") throw new RoomLockedError();
    const preActive = await this.db
      .select({ displayName: participants.displayName })
      .from(participants)
      .where(and(eq(participants.roomId, roomId), isNull(participants.leftAt)));
    if (preActive.length >= preRoom.capacity) {
      throw new RoomFullError(`Room has reached maximum capacity of ${preRoom.capacity}`);
    }
    if (preActive.some((p) => normalizeDisplayName(p.displayName) === normalizeDisplayName(input.displayName))) {
      throw new DuplicateDisplayNameError();
    }
    const preHash = preRoom.roomPasswordHash;
    if (preHash) {
      const trimmed = input.password?.trim();
      if (!trimmed) throw new RoomPasswordError("PASSWORD_REQUIRED");
      const ok = await bcrypt.compare(trimmed, preHash);
      if (!ok) throw new RoomPasswordError("WRONG_PASSWORD");
    }
    return await this.db.transaction(async (tx) => {
      await this.applyTransactionTimeouts(tx);
      const [room] = await tx.select().from(rooms).where(eq(rooms.id, roomId)).for("update");
      if (!room) throw new Error("Room not found");
      if (room.status === "ended") throw new RoomEndedError();
      if (room.expiresAt.getTime() <= Date.now()) throw new RoomEndedError("Room has expired");
      if (room.status === "locked") throw new RoomLockedError();

      const active = await tx
        .select({ displayName: participants.displayName })
        .from(participants)
        .where(and(eq(participants.roomId, roomId), isNull(participants.leftAt)));

      if (active.length >= room.capacity) {
        throw new RoomFullError(`Room has reached maximum capacity of ${room.capacity}`);
      }
      const wanted = normalizeDisplayName(input.displayName);
      if (active.some((p) => normalizeDisplayName(p.displayName) === wanted)) {
        throw new DuplicateDisplayNameError();
      }

      // Password was verified against preHash before the transaction. If
      // the hash changed under us, the verification no longer applies:
      // a removed password lets the join proceed; a new/changed password
      // requires a fresh attempt (never join on a stale verification).
      if (room.roomPasswordHash && room.roomPasswordHash !== preHash) {
        const trimmed = input.password?.trim();
        if (!trimmed) throw new RoomPasswordError("PASSWORD_REQUIRED");
        throw new RoomPasswordError("WRONG_PASSWORD");
      }

      const participantId = generateSecureId("part");
      const now = new Date();
      const [insertedParticipant] = await tx.insert(participants).values({
        id: participantId,
        roomId,
        displayName: input.displayName.trim(),
        avatar: input.avatar || DEFAULT_AVATAR_ID,
        role: "member",
        sessionSecretHash: hashSessionSecret(input.sessionSecret),
        joinedAt: now,
        lastSeenAt: now,
        canScreenShare: true,
        isMutedByHost: false,
      }).returning();

      return {
        room: this.mapRoom(room),
        participant: this.mapParticipant(insertedParticipant),
      };
    });
  }

  async verifyParticipantSession(
    roomId: string,
    participantId: string,
    sessionSecret: string
  ): Promise<ParticipantModel | null> {
    const [room] = await this.db.select({ status: rooms.status, expiresAt: rooms.expiresAt })
      .from(rooms)
      .where(eq(rooms.id, roomId))
      .limit(1);
    if (!room || room.status === "ended" || room.expiresAt.getTime() <= Date.now()) return null;

    const [row] = await this.db
      .select()
      .from(participants)
      .where(and(eq(participants.id, participantId), eq(participants.roomId, roomId), isNull(participants.leftAt)))
      .limit(1);
    if (!row) return null;
    if (!verifySessionSecret(sessionSecret, row.sessionSecretHash)) return null;

    const now = new Date();
    // Throttle: session verification runs on every authenticated poll, so
    // only write lastSeenAt when it is stale (conditional update also makes
    // concurrent verifies collapse to at most one write per interval).
    if (now.getTime() - row.lastSeenAt.getTime() >= LAST_SEEN_WRITE_THROTTLE_MS) {
      await this.db.update(participants).set({ lastSeenAt: now })
        .where(and(
          eq(participants.id, participantId),
          isNull(participants.leftAt),
          lt(participants.lastSeenAt, new Date(now.getTime() - LAST_SEEN_WRITE_THROTTLE_MS)),
        ));
      return this.mapParticipant({ ...row, lastSeenAt: now });
    }
    return this.mapParticipant(row);
  }

  async leaveRoom(participantId: string): Promise<LeaveRoomResult> {
    await this.ensureSchema();
    const [participant] = await this.db
      .select({ roomId: participants.roomId, leftAt: participants.leftAt })
      .from(participants)
      .where(eq(participants.id, participantId))
      .limit(1);
    if (!participant) return { roomId: null, roomCode: null, promotedParticipantId: null, wasHost: false };

    return await this.db.transaction(async (tx) => {
      await this.applyTransactionTimeouts(tx);
      const [room] = await tx.select().from(rooms)
        .where(eq(rooms.id, participant.roomId)).for("update");
      const now = new Date();
      const [left] = await tx.update(participants)
        .set({ leftAt: now })
        .where(and(eq(participants.id, participantId), isNull(participants.leftAt)))
        .returning({ id: participants.id });

      let promotedParticipantId: string | null = null;
      const wasHost = Boolean(left && room && room.hostParticipantId === participantId);
      // Host leaving promotes the oldest remaining participant — including
      // in locked rooms (production previously orphaned the room entirely).
      if (
        left && room && room.hostParticipantId === participantId &&
        room.status !== "ended" && room.expiresAt.getTime() > Date.now()
      ) {
        await tx.update(participants).set({ role: "member" })
          .where(eq(participants.id, participantId));
        const [nextHost] = await tx.select({ id: participants.id })
          .from(participants)
          .where(and(eq(participants.roomId, room.id), isNull(participants.leftAt)))
          .orderBy(asc(participants.joinedAt), asc(participants.id))
          .limit(1)
          .for("update");
        if (nextHost) {
          await tx.update(participants).set({ role: "host" })
            .where(and(eq(participants.id, nextHost.id), isNull(participants.leftAt)));
          await tx.update(rooms).set({ hostParticipantId: nextHost.id })
            .where(eq(rooms.id, room.id));
          promotedParticipantId = nextHost.id;
        } else {
          await tx.update(rooms).set({ hostParticipantId: null })
            .where(eq(rooms.id, room.id));
        }
      }

      return {
        roomId: participant.roomId,
        roomCode: room?.roomCode ?? null,
        promotedParticipantId,
        wasHost,
      };
    });
  }

  async endRoom(roomId: string, actorParticipantId?: string): Promise<void> {
    const now = new Date();
    await this.db.transaction(async (tx) => {
      await this.applyTransactionTimeouts(tx);
      const [room] = await tx.select().from(rooms)
        .where(eq(rooms.id, roomId)).for("update");
      if (!room) throw new Error("Room not found");
      await this.assertActorIsHostTx(tx as never, room, actorParticipantId);
      // Guarded transition: ending an already-ended room is an error, and
      // no other path may flip an ended room back (see updateRoomLock).
      if (room.status === "ended") throw new RoomEndedError();
      await tx.update(rooms).set({ status: "ended" })
        .where(and(eq(rooms.id, roomId), ne(rooms.status, "ended")));
      await tx.update(participants).set({ leftAt: now })
        .where(and(eq(participants.roomId, roomId), isNull(participants.leftAt)));
    });
  }

  /**
   * Update a room only while it is mutable (not ended, not expired), with
   * the acting host re-verified under the room-row lock (TOCTOU guard).
   */
  private async updateMutableRoom(
    roomId: string,
    set: Partial<typeof rooms.$inferInsert>,
    actorParticipantId?: string,
  ): Promise<RoomModel> {
    return await this.db.transaction(async (tx) => {
      await this.applyTransactionTimeouts(tx);
      const [room] = await tx.select().from(rooms)
        .where(eq(rooms.id, roomId)).for("update");
      if (!room) throw new Error("Room not found");
      await this.assertActorIsHostTx(tx as never, room, actorParticipantId);
      if (room.status === "ended" || room.expiresAt.getTime() <= Date.now()) {
        throw new RoomEndedError(
          room.expiresAt.getTime() <= Date.now() ? "Room has expired" : "Room has ended",
        );
      }
      const [updated] = await tx.update(rooms).set(set)
        .where(eq(rooms.id, roomId))
        .returning();
      return this.mapRoom(updated);
    });
  }

  async updateRoomLock(roomId: string, locked: boolean, actorParticipantId?: string): Promise<RoomModel> {
    return this.updateMutableRoom(roomId, { status: locked ? "locked" : "active" }, actorParticipantId);
  }

  async updateRoomTitle(roomId: string, title: string, actorParticipantId?: string): Promise<RoomModel> {
    return this.updateMutableRoom(roomId, { title: title.trim() }, actorParticipantId);
  }

  async transferHost(roomId: string, newHostParticipantId: string, actorParticipantId?: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.applyTransactionTimeouts(tx);
      const [room] = await tx.select().from(rooms).where(eq(rooms.id, roomId)).for("update");
      if (!room) throw new Error("Room not found");
      await this.assertActorIsHostTx(tx as never, room, actorParticipantId);
      if (actorParticipantId && actorParticipantId === newHostParticipantId) {
        throw new UnauthorizedHostError("Host cannot transfer to themselves");
      }
      if (room.status === "ended" || room.expiresAt.getTime() <= Date.now()) {
        throw new RoomEndedError();
      }

      const [target] = await tx.select().from(participants).where(and(
        eq(participants.id, newHostParticipantId),
        eq(participants.roomId, roomId),
        isNull(participants.leftAt),
      )).limit(1);
      if (!target) throw new Error("Target participant not active in room");

      if (room.hostParticipantId && room.hostParticipantId !== newHostParticipantId) {
        await tx.update(participants).set({ role: "member" }).where(and(
          eq(participants.id, room.hostParticipantId), eq(participants.roomId, roomId),
        ));
      }
      await tx.update(participants).set({ role: "host" }).where(and(
        eq(participants.id, newHostParticipantId), eq(participants.roomId, roomId), isNull(participants.leftAt),
      ));
      await tx.update(rooms).set({ hostParticipantId: newHostParticipantId }).where(eq(rooms.id, roomId));
    });
  }

  async kickParticipant(participantId: string, actorParticipantId?: string): Promise<void> {
    const [participant] = await this.db
      .select({ roomId: participants.roomId })
      .from(participants)
      .where(eq(participants.id, participantId))
      .limit(1);
    if (!participant) {
      if (actorParticipantId) throw new Error("Participant not found");
      return;
    }
    // Lock the room row so kick cannot interleave with transfer/leave
    // promotion and leave hostParticipantId pointing at a kicked user.
    await this.db.transaction(async (tx) => {
      await this.applyTransactionTimeouts(tx);
      const [room] = await tx.select().from(rooms)
        .where(eq(rooms.id, participant.roomId)).for("update");
      if (!room) throw new Error("Room not found");
      await this.assertActorIsHostTx(tx as never, room, actorParticipantId);
      if (actorParticipantId && actorParticipantId === participantId) {
        throw new UnauthorizedHostError("Host cannot kick themselves");
      }
      await tx.update(participants)
        .set({ leftAt: new Date(), role: "member" })
        .where(and(eq(participants.id, participantId), isNull(participants.leftAt)));
    });
  }

  async updateParticipantPermissions(
    participantId: string,
    permissions: { canScreenShare?: boolean; isMutedByHost?: boolean },
    actorParticipantId?: string
  ): Promise<ParticipantModel> {
    const updateData: Partial<typeof participants.$inferInsert> = {};
    if (typeof permissions.canScreenShare === "boolean") {
      updateData.canScreenShare = permissions.canScreenShare;
    }
    if (typeof permissions.isMutedByHost === "boolean") {
      updateData.isMutedByHost = permissions.isMutedByHost;
    }

    return await this.db.transaction(async (tx) => {
      await this.applyTransactionTimeouts(tx);
      const [participant] = await tx.select({ roomId: participants.roomId })
        .from(participants)
        .where(and(eq(participants.id, participantId), isNull(participants.leftAt)))
        .limit(1);
      if (!participant) throw new Error("Participant not found");
      const [room] = await tx.select()
        .from(rooms).where(eq(rooms.id, participant.roomId)).for("update");
      if (room) await this.assertActorIsHostTx(tx as never, room, actorParticipantId);
      if (!room || room.status === "ended" || room.expiresAt.getTime() <= Date.now()) {
        throw new RoomEndedError();
      }
      const [updated] = await tx.update(participants).set(updateData)
        .where(and(eq(participants.id, participantId), isNull(participants.leftAt)))
        .returning();
      if (!updated) throw new Error("Participant not found");
      return this.mapParticipant(updated);
    });
  }

  async setRoomPassword(roomId: string, passwordHash: string | null, actorParticipantId?: string): Promise<void> {
    await this.updateMutableRoom(roomId, { roomPasswordHash: passwordHash }, actorParticipantId);
  }

  async verifyRoomPassword(roomId: string, password: string | undefined): Promise<boolean> {
    const [row] = await this.db
      .select({ roomPasswordHash: rooms.roomPasswordHash })
      .from(rooms)
      .where(eq(rooms.id, roomId))
      .limit(1);
    if (!row) return false;
    return verifyPasswordAgainstHash(row.roomPasswordHash, password);
  }

  async purgeExpired(now = new Date()): Promise<string[]> {
    await this.ensureSchema();
    // Media tables are created by the queue store/migration; they may not
    // exist yet on a fresh database.
    const [mediaTables] = await this.client`
      SELECT to_regclass('public.media_queue_items') IS NOT NULL AS items,
             to_regclass('public.media_playback_states') IS NOT NULL AS playback`;
    const hasQueue = Boolean(mediaTables?.items);
    const hasPlayback = Boolean(mediaTables?.playback);
    return await this.db.transaction(async (tx) => {
      await this.applyTransactionTimeouts(tx);
      // Bounded batch: one purge must not become an unbounded transaction
      // (the opportunistic purge runs again on later room creations).
      const expired = await tx.select({ id: rooms.id, roomCode: rooms.roomCode })
        .from(rooms)
        .where(lte(rooms.expiresAt, now))
        .orderBy(asc(rooms.expiresAt))
        .limit(100);
      const codes = expired.map((r) => r.roomCode);
      if (codes.length > 0) {
        // Media queue tables are keyed by room_code. Delete explicitly so
        // cleanup works even before the FK migration is applied; room
        // deletion then cascades participants/room_sessions.
        if (hasQueue) await tx.execute(sql`DELETE FROM media_queue_items WHERE room_code IN (${sql.join(codes.map((c) => sql`${c}`), sql`, `)})`);
        if (hasPlayback) await tx.execute(sql`DELETE FROM media_playback_states WHERE room_code IN (${sql.join(codes.map((c) => sql`${c}`), sql`, `)})`);
        await tx.delete(rooms).where(inArray(rooms.id, expired.map((r) => r.id)));
      }
      // Orphaned queue rows (rooms deleted before FKs existed / code reuse).
      if (hasQueue) await tx.execute(sql`DELETE FROM media_queue_items WHERE ctid IN (SELECT ctid FROM media_queue_items WHERE room_code NOT IN (SELECT room_code FROM rooms) LIMIT 500)`);
      if (hasPlayback) await tx.execute(sql`DELETE FROM media_playback_states WHERE ctid IN (SELECT ctid FROM media_playback_states WHERE room_code NOT IN (SELECT room_code FROM rooms) LIMIT 500)`);
      await tx.execute(sql`
        DELETE FROM rate_limit_buckets
        WHERE "key" IN (
          SELECT "key" FROM rate_limit_buckets
          WHERE window_started_at < ${new Date(now.getTime() - 15 * 60 * 1000)}
          LIMIT 500
        )`);
      return codes;
    });
  }

  private mapRoom(r: typeof rooms.$inferSelect): RoomModel {
    return {
      id: r.id,
      roomCode: r.roomCode,
      title: r.title,
      capacity: r.capacity as RoomCapacity,
      status: r.status as RoomStatus,
      hostParticipantId: r.hostParticipantId,
      roomPasswordHash: r.roomPasswordHash ?? null,
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      settings: r.settings || { allowScreenShare: true, allowChat: true },
    };
  }

  private mapParticipant(p: typeof participants.$inferSelect): ParticipantModel {
    return {
      id: p.id,
      roomId: p.roomId,
      displayName: p.displayName,
      avatar: p.avatar,
      role: p.role as ParticipantModel["role"],
      sessionSecretHash: p.sessionSecretHash,
      joinedAt: p.joinedAt,
      lastSeenAt: p.lastSeenAt,
      leftAt: p.leftAt,
      canScreenShare: p.canScreenShare,
      isMutedByHost: p.isMutedByHost,
    };
  }
}
