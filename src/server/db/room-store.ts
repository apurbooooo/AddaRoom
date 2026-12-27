import {
  RoomModel,
  ParticipantModel,
  RoomCapacity,
} from "@/types";
import { generateSecureId, hashSessionSecret, verifySessionSecret } from "@/lib/crypto";
import { DEFAULT_AVATAR_ID } from "@/lib/avatar-catalog";
import bcrypt from "bcryptjs";

export interface CreateRoomInput {
  roomCode: string;
  title: string;
  capacity: RoomCapacity;
  hostName: string;
  hostAvatar?: string;
  sessionSecret: string;
}

export interface JoinRoomInput {
  displayName: string;
  avatar?: string;
  sessionSecret: string;
  /**
   * Plaintext room password (if any). Verified INSIDE the join
   * transaction/lock, after locked/full checks, so it cannot be raced
   * against a password change and bcrypt is not paid for locked/full rooms.
   */
  password?: string;
}

export interface JoinRoomResult {
  room: RoomModel;
  participant: ParticipantModel;
}

export interface LeaveRoomResult {
  roomId: string | null;
  roomCode: string | null;
  /** Set when the leaving participant was host and someone was promoted. */
  promotedParticipantId: string | null;
}

export interface IRoomStore {
  consumeRateLimit(key: string, limit: number, windowMs: number): Promise<boolean>;
  createRoom(input: CreateRoomInput): Promise<{ room: RoomModel; hostParticipant: ParticipantModel }>;
  getRoomByCode(roomCode: string): Promise<RoomModel | null>;
  getRoomById(roomId: string): Promise<RoomModel | null>;
  getActiveParticipants(roomId: string): Promise<ParticipantModel[]>;
  getParticipantById(participantId: string): Promise<ParticipantModel | null>;
  getParticipantsByIds(participantIds: string[]): Promise<ParticipantModel[]>;
  joinRoom(roomId: string, input: JoinRoomInput): Promise<JoinRoomResult>;
  verifyParticipantSession(roomId: string, participantId: string, sessionSecret: string): Promise<ParticipantModel | null>;
  leaveRoom(participantId: string): Promise<LeaveRoomResult>;
  endRoom(roomId: string): Promise<void>;
  updateRoomLock(roomId: string, locked: boolean): Promise<RoomModel>;
  updateRoomTitle(roomId: string, title: string): Promise<RoomModel>;
  transferHost(roomId: string, newHostParticipantId: string): Promise<void>;
  kickParticipant(participantId: string): Promise<void>;
  updateParticipantPermissions(
    participantId: string,
    permissions: { canScreenShare?: boolean; isMutedByHost?: boolean }
  ): Promise<ParticipantModel>;
  /** Set (or clear) a bcrypt-hashed room password. Pass null to remove. */
  setRoomPassword(roomId: string, passwordHash: string | null): Promise<void>;
  /** Verify a plaintext password against the stored hash. Returns true if no password set (open room). */
  verifyRoomPassword(roomId: string, password: string | undefined): Promise<boolean>;
  /**
   * Delete expired rooms (cascading to participants/sessions/queue in
   * Postgres) and stale rate-limit buckets. Returns purged room codes so
   * callers can clean code-keyed stores (memory media queue).
   */
  purgeExpired(now?: Date): Promise<string[]>;
}

export class RoomFullError extends Error {
  constructor(message = "Room is at maximum capacity") {
    super(message);
    this.name = "RoomFullError";
  }
}

export class RoomLockedError extends Error {
  constructor(message = "Room is locked by the host") {
    super(message);
    this.name = "RoomLockedError";
  }
}

export class RoomEndedError extends Error {
  constructor(message = "Room has ended") {
    super(message);
    this.name = "RoomEndedError";
  }
}

export class UnauthorizedHostError extends Error {
  constructor(message = "Only the room host can perform this action") {
    super(message);
    this.name = "UnauthorizedHostError";
  }
}

export class RoomPasswordError extends Error {
  constructor(
    public readonly code: "PASSWORD_REQUIRED" | "WRONG_PASSWORD",
    message = code === "PASSWORD_REQUIRED" ? "This room requires a password to join." : "Incorrect room password."
  ) {
    super(message);
    this.name = "RoomPasswordError";
  }
}

export class RoomCodeCollisionError extends Error {
  constructor(message = "Room code already in use") {
    super(message);
    this.name = "RoomCodeCollisionError";
  }
}

export class DuplicateDisplayNameError extends Error {
  constructor(message = "Someone in this room already uses that display name. Please choose another.") {
    super(message);
    this.name = "DuplicateDisplayNameError";
  }
}

export function normalizeDisplayName(name: string): string {
  return name.trim().toLowerCase();
}

/** Shared password verification: trims input (matching how passwords are set). */
export async function verifyPasswordAgainstHash(
  hash: string | null,
  password: string | undefined,
): Promise<boolean> {
  if (!hash) return true; // no password set — open room
  const trimmed = password?.trim();
  if (!trimmed) return false; // password required but not provided
  return bcrypt.compare(trimmed, hash);
}

export function assertRoomJoinableState(room: Pick<RoomModel, "status" | "expiresAt">): void {
  if (room.status === "ended") throw new RoomEndedError();
  if (room.expiresAt.getTime() <= Date.now()) throw new RoomEndedError("Room has expired");
  if (room.status === "locked") throw new RoomLockedError();
}

export function assertRoomMutableState(room: Pick<RoomModel, "status" | "expiresAt">): void {
  if (room.status === "ended") throw new RoomEndedError();
  if (room.expiresAt.getTime() <= Date.now()) throw new RoomEndedError("Room has expired");
}

/**
 * MemoryRoomStore: in-memory store for development and testing.
 * All check-then-act sequences run in one synchronous turn (no awaits
 * between check and mutation) so concurrent calls cannot interleave.
 */
export class MemoryRoomStore implements IRoomStore {
  private rooms: Map<string, RoomModel> = new Map();
  private participants: Map<string, ParticipantModel> = new Map();
  private rateLimitBuckets = new Map<string, { startedAt: number; hits: number }>();
  private rateLimitOperations = 0;

  async consumeRateLimit(key: string, limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    if (++this.rateLimitOperations % 128 === 0) {
      for (const [bucketKey, value] of this.rateLimitBuckets) {
        if (now - value.startedAt >= windowMs) this.rateLimitBuckets.delete(bucketKey);
      }
    }
    const bucket = this.rateLimitBuckets.get(key);
    if (!bucket || now - bucket.startedAt >= windowMs) {
      this.rateLimitBuckets.set(key, { startedAt: now, hits: 1 });
      return true;
    }
    bucket.hits++;
    return bucket.hits <= limit;
  }

  async createRoom(input: CreateRoomInput): Promise<{ room: RoomModel; hostParticipant: ParticipantModel }> {
    const roomCode = input.roomCode.toLowerCase().trim();
    for (const existing of this.rooms.values()) {
      if (existing.roomCode === roomCode) throw new RoomCodeCollisionError();
    }
    const roomId = generateSecureId("rm");
    const hostId = generateSecureId("part");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000); // 24 hours

    const room: RoomModel = {
      id: roomId,
      roomCode,
      title: input.title.trim(),
      capacity: input.capacity,
      status: "active",
      hostParticipantId: hostId,
      roomPasswordHash: null,
      createdAt: now,
      expiresAt,
      settings: {
        allowScreenShare: true,
        allowChat: true,
      },
    };

    const hostParticipant: ParticipantModel = {
      id: hostId,
      roomId,
      displayName: input.hostName.trim(),
      avatar: input.hostAvatar || DEFAULT_AVATAR_ID,
      role: "host",
      sessionSecretHash: hashSessionSecret(input.sessionSecret),
      joinedAt: now,
      lastSeenAt: now,
      leftAt: null,
      canScreenShare: true,
      isMutedByHost: false,
    };

    this.rooms.set(room.id, room);
    this.participants.set(hostParticipant.id, hostParticipant);

    return { room: { ...room }, hostParticipant: { ...hostParticipant } };
  }

  async getRoomByCode(roomCode: string): Promise<RoomModel | null> {
    const normalized = roomCode.toLowerCase().trim();
    for (const r of this.rooms.values()) {
      if (r.roomCode === normalized) {
        return { ...r };
      }
    }
    return null;
  }

  async getRoomById(roomId: string): Promise<RoomModel | null> {
    const r = this.rooms.get(roomId);
    return r ? { ...r } : null;
  }

  async getActiveParticipants(roomId: string): Promise<ParticipantModel[]> {
    const list: ParticipantModel[] = [];
    for (const p of this.participants.values()) {
      if (p.roomId === roomId && p.leftAt === null) {
        list.push({ ...p });
      }
    }
    list.sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime());
    return list;
  }

  async getParticipantById(participantId: string): Promise<ParticipantModel | null> {
    const p = this.participants.get(participantId);
    return p ? { ...p } : null;
  }

  async getParticipantsByIds(participantIds: string[]): Promise<ParticipantModel[]> {
    return participantIds
      .map((id) => this.participants.get(id))
      .filter((p): p is ParticipantModel => !!p)
      .map((p) => ({ ...p }));
  }

  /** Synchronous join preconditions: state, capacity, duplicate name. */
  private assertCanJoin(room: RoomModel, displayName: string): void {
    assertRoomJoinableState(room);
    let activeCount = 0;
    const wanted = normalizeDisplayName(displayName);
    for (const participant of this.participants.values()) {
      if (participant.roomId !== room.id || participant.leftAt !== null) continue;
      activeCount++;
      if (normalizeDisplayName(participant.displayName) === wanted) {
        throw new DuplicateDisplayNameError();
      }
    }
    if (activeCount >= room.capacity) {
      throw new RoomFullError(`Room has reached maximum capacity of ${room.capacity}`);
    }
  }

  async joinRoom(roomId: string, input: JoinRoomInput): Promise<JoinRoomResult> {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error("Room not found");

    // Locked/full/duplicate checks BEFORE paying bcrypt cost.
    this.assertCanJoin(room, input.displayName);

    if (room.roomPasswordHash) {
      const trimmed = input.password?.trim();
      if (!trimmed) throw new RoomPasswordError("PASSWORD_REQUIRED");
      const ok = await bcrypt.compare(trimmed, room.roomPasswordHash);
      if (!ok) throw new RoomPasswordError("WRONG_PASSWORD");
      // The await above is an interleaving point: re-validate everything
      // (state, capacity, name, and that the password hash did not change
      // under us) in one synchronous turn before inserting.
      const current = this.rooms.get(roomId);
      if (!current) throw new Error("Room not found");
      this.assertCanJoin(current, input.displayName);
      if (current.roomPasswordHash !== room.roomPasswordHash) {
        // Password changed mid-join; require a fresh attempt.
        throw new RoomPasswordError("WRONG_PASSWORD");
      }
    }

    const now = new Date();
    const participant: ParticipantModel = {
      id: generateSecureId("part"),
      roomId,
      displayName: input.displayName.trim(),
      avatar: input.avatar || DEFAULT_AVATAR_ID,
      role: "member",
      sessionSecretHash: hashSessionSecret(input.sessionSecret),
      joinedAt: now,
      lastSeenAt: now,
      leftAt: null,
      canScreenShare: true,
      isMutedByHost: false,
    };

    this.participants.set(participant.id, participant);
    return { room: { ...room }, participant: { ...participant } };
  }

  async verifyParticipantSession(
    roomId: string,
    participantId: string,
    sessionSecret: string
  ): Promise<ParticipantModel | null> {
    const p = this.participants.get(participantId);
    if (!p || p.roomId !== roomId || p.leftAt !== null) {
      return null;
    }

    const room = this.rooms.get(roomId);
    if (!room || room.status === "ended" || room.expiresAt.getTime() <= Date.now()) return null;

    if (!verifySessionSecret(sessionSecret, p.sessionSecretHash)) {
      return null;
    }

    p.lastSeenAt = new Date();
    return { ...p };
  }

  async leaveRoom(participantId: string): Promise<LeaveRoomResult> {
    const p = this.participants.get(participantId);
    if (!p) return { roomId: null, roomCode: null, promotedParticipantId: null };
    const room = this.rooms.get(p.roomId);
    const wasActive = p.leftAt === null;
    if (wasActive) p.leftAt = new Date();

    let promotedParticipantId: string | null = null;
    // Host leaving promotes the oldest remaining participant — including in
    // locked rooms (a locked room still needs a host to unlock/end it).
    if (
      wasActive && room && room.hostParticipantId === participantId &&
      room.status !== "ended" && room.expiresAt.getTime() > Date.now()
    ) {
      p.role = "member";
      const remaining = [...this.participants.values()]
        .filter((candidate) => candidate.roomId === room.id && candidate.leftAt === null)
        .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || a.id.localeCompare(b.id));
      const nextHost = remaining[0];
      if (nextHost) {
        nextHost.role = "host";
        room.hostParticipantId = nextHost.id;
        promotedParticipantId = nextHost.id;
      } else {
        room.hostParticipantId = null;
      }
    }

    return { roomId: p.roomId, roomCode: room?.roomCode ?? null, promotedParticipantId };
  }

  async endRoom(roomId: string): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error("Room not found");
    if (room.status === "ended") throw new RoomEndedError();
    room.status = "ended";
    for (const p of this.participants.values()) {
      if (p.roomId === roomId && p.leftAt === null) {
        p.leftAt = new Date();
      }
    }
  }

  async updateRoomLock(roomId: string, locked: boolean): Promise<RoomModel> {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error("Room not found");
    // Guard: an ended/expired room must never flip back to active/locked.
    assertRoomMutableState(room);
    room.status = locked ? "locked" : "active";
    return { ...room };
  }

  async updateRoomTitle(roomId: string, title: string): Promise<RoomModel> {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error("Room not found");
    assertRoomMutableState(room);
    room.title = title.trim();
    return { ...room };
  }

  async transferHost(roomId: string, newHostParticipantId: string): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error("Room not found");
    assertRoomMutableState(room);

    const target = this.participants.get(newHostParticipantId);
    if (!target || target.roomId !== roomId || target.leftAt !== null) {
      throw new Error("Target participant not active in room");
    }

    if (room.hostParticipantId && room.hostParticipantId !== newHostParticipantId) {
      const oldHost = this.participants.get(room.hostParticipantId);
      if (oldHost) oldHost.role = "member";
    }
    target.role = "host";
    room.hostParticipantId = newHostParticipantId;
  }

  async kickParticipant(participantId: string): Promise<void> {
    const p = this.participants.get(participantId);
    if (!p || p.leftAt !== null) return;
    p.leftAt = new Date();
    p.role = "member";
  }

  async updateParticipantPermissions(
    participantId: string,
    permissions: { canScreenShare?: boolean; isMutedByHost?: boolean }
  ): Promise<ParticipantModel> {
    const p = this.participants.get(participantId);
    if (!p || p.leftAt !== null) throw new Error("Participant not found");
    const room = this.rooms.get(p.roomId);
    if (!room) throw new Error("Room not found");
    assertRoomMutableState(room);
    if (typeof permissions.canScreenShare === "boolean") {
      p.canScreenShare = permissions.canScreenShare;
    }
    if (typeof permissions.isMutedByHost === "boolean") {
      p.isMutedByHost = permissions.isMutedByHost;
    }
    return { ...p };
  }

  async setRoomPassword(roomId: string, passwordHash: string | null): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error("Room not found");
    assertRoomMutableState(room);
    room.roomPasswordHash = passwordHash;
  }

  async verifyRoomPassword(roomId: string, password: string | undefined): Promise<boolean> {
    const room = this.rooms.get(roomId);
    if (!room) return false;
    return verifyPasswordAgainstHash(room.roomPasswordHash, password);
  }

  async purgeExpired(now = new Date()): Promise<string[]> {
    const purgedCodes: string[] = [];
    for (const room of [...this.rooms.values()]) {
      if (room.expiresAt.getTime() <= now.getTime()) {
        purgedCodes.push(room.roomCode);
        this.rooms.delete(room.id);
        for (const p of [...this.participants.values()]) {
          if (p.roomId === room.id) this.participants.delete(p.id);
        }
      }
    }
    for (const [key, bucket] of this.rateLimitBuckets) {
      if (now.getTime() - bucket.startedAt >= 15 * 60 * 1000) {
        this.rateLimitBuckets.delete(key);
      }
    }
    return purgedCodes;
  }
}
