import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MemoryRoomStore,
  UnauthorizedHostError,
} from "../db/room-store";
import { setRoomPasswordSchema } from "@/lib/validations";

// --- Route-level mocks (LiveKit + rate limit + deterministic room code) ---
const createLiveKitToken = vi.fn(async () => "token");
const revokeLiveKitParticipant = vi.fn(async () => 1_700_000_000);
const deleteMovieIngressBestEffort = vi.fn(async () => undefined);

vi.mock("@/server/livekit", () => ({
  assertLiveKitConfigured: vi.fn(),
  createLiveKitToken: (...args: unknown[]) => createLiveKitToken(...(args as [])),
  revokeLiveKitParticipant: (...args: unknown[]) =>
    revokeLiveKitParticipant(...(args as [])),
  notifyLiveKitParticipantKicked: vi.fn(async () => undefined),
  notifyLiveKitHostTransferred: vi.fn(async () => undefined),
  setLiveKitParticipantHostPermissions: vi.fn(async () => true),
  closeLiveKitRoom: vi.fn(async () => undefined),
  deleteMovieIngressBestEffort: (...args: unknown[]) =>
    deleteMovieIngressBestEffort(...(args as [])),
  waitForTokenRevocationSecond: vi.fn(async () => undefined),
}));

vi.mock("@/server/rate-limit", () => ({
  checkEndpointRateLimit: vi.fn().mockResolvedValue({ allowed: true, retryAfterSeconds: 0 }),
  checkRoomJoinAttemptLimit: vi.fn().mockResolvedValue({ allowed: true, retryAfterSeconds: 0 }),
  recordRoomJoinFailure: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/crypto", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/crypto")>();
  return { ...original, generateRoomCode: () => "zzzzz-zzzzz".replace(/z/g, "4") };
});

async function makeRoom(store: MemoryRoomStore, code = "abcde-fghjk") {
  return store.createRoom({
    roomCode: code, title: "Test Room", capacity: 4,
    hostName: "Host", sessionSecret: "host-secret",
  });
}

describe("host-auth TOCTOU recheck inside store mutations", () => {
  it("a demoted host can no longer lock/title/password/end/kick/transfer", async () => {
    const store = new MemoryRoomStore();
    const { room, hostParticipant } = await makeRoom(store);
    const { participant: guest } = await store.joinRoom(room.id, {
      displayName: "Guest", sessionSecret: "g1",
    });
    // Host transfers away; the old host's route-level auth would have
    // passed moments earlier, but every mutation re-checks the actor.
    await store.transferHost(room.id, guest.id, hostParticipant.id);

    await expect(store.updateRoomLock(room.id, true, hostParticipant.id))
      .rejects.toBeInstanceOf(UnauthorizedHostError);
    await expect(store.updateRoomTitle(room.id, "Hacked", hostParticipant.id))
      .rejects.toBeInstanceOf(UnauthorizedHostError);
    await expect(store.setRoomPassword(room.id, "hash", hostParticipant.id))
      .rejects.toBeInstanceOf(UnauthorizedHostError);
    await expect(store.endRoom(room.id, hostParticipant.id))
      .rejects.toBeInstanceOf(UnauthorizedHostError);
    await expect(store.kickParticipant(guest.id, hostParticipant.id))
      .rejects.toBeInstanceOf(UnauthorizedHostError);
    await expect(store.transferHost(room.id, hostParticipant.id, hostParticipant.id))
      .rejects.toBeInstanceOf(UnauthorizedHostError);
    await expect(store.updateParticipantPermissions(
      hostParticipant.id, { isMutedByHost: true }, hostParticipant.id,
    )).rejects.toBeInstanceOf(UnauthorizedHostError);
    await expect(store.assertRoomHost(room.id, hostParticipant.id))
      .rejects.toBeInstanceOf(UnauthorizedHostError);

    // The real host still can.
    await expect(store.updateRoomLock(room.id, true, guest.id)).resolves.toBeTruthy();
    expect((await store.getRoomById(room.id))?.status).toBe("locked");
  });

  it("host cannot kick or transfer to themselves via the store", async () => {
    const store = new MemoryRoomStore();
    const { room, hostParticipant } = await makeRoom(store);
    await expect(store.kickParticipant(hostParticipant.id, hostParticipant.id))
      .rejects.toBeInstanceOf(UnauthorizedHostError);
    await expect(store.transferHost(room.id, hostParticipant.id, hostParticipant.id))
      .rejects.toBeInstanceOf(UnauthorizedHostError);
  });
});

describe("leaveRoom wasHost (movie ingress revoke trigger)", () => {
  it("reports wasHost for host leave (with and without promotion), not guest", async () => {
    const store = new MemoryRoomStore();
    const { room, hostParticipant } = await makeRoom(store);
    const { participant: guest } = await store.joinRoom(room.id, {
      displayName: "Guest", sessionSecret: "g1",
    });
    expect((await store.leaveRoom(guest.id)).wasHost).toBe(false);
    const hostLeave = await store.leaveRoom(hostParticipant.id);
    expect(hostLeave.wasHost).toBe(true);
    expect(hostLeave.promotedParticipantId).toBeNull();
  });
});

describe("lastSeenAt write throttle", () => {
  it("does not rewrite lastSeenAt on every session verify", async () => {
    const store = new MemoryRoomStore();
    const { room, hostParticipant } = await makeRoom(store);
    const first = await store.verifyParticipantSession(room.id, hostParticipant.id, "host-secret");
    const second = await store.verifyParticipantSession(room.id, hostParticipant.id, "host-secret");
    expect(first?.lastSeenAt.getTime()).toBe(hostParticipant.lastSeenAt.getTime());
    expect(second?.lastSeenAt.getTime()).toBe(hostParticipant.lastSeenAt.getTime());
  });
});

describe("password byte limit + trim consistency", () => {
  const auth = { participantId: "part_1", sessionSecret: "secret" };

  it("rejects passwords over 72 UTF-8 bytes when setting (multibyte)", () => {
    // 20 Bengali chars = 60 bytes (ok), 30 chars = 90 bytes (bcrypt would
    // truncate and collide with other passwords sharing the prefix).
    expect(setRoomPasswordSchema.safeParse({ ...auth, password: "ক".repeat(20) }).success).toBe(true);
    expect(setRoomPasswordSchema.safeParse({ ...auth, password: "ক".repeat(30) }).success).toBe(false);
    expect(setRoomPasswordSchema.safeParse({ ...auth, password: "a".repeat(50) }).success).toBe(true);
    // Trimming happens before the byte count, matching verification.
    expect(setRoomPasswordSchema.safeParse({ ...auth, password: `  ${"ক".repeat(20)}  ` }).success).toBe(true);
  });
});

describe("rate-limit Retry-After accuracy", () => {
  it("reports seconds until the window actually resets, not a fixed 900", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const store = new MemoryRoomStore();
      await store.consumeRateLimit("k", 1, 60_000);
      vi.advanceTimersByTime(45_000);
      const blocked = await store.consumeRateLimit("k", 1, 60_000);
      expect(blocked.allowed).toBe(false);
      expect(blocked.retryAfterSeconds).toBe(15);
      const peeked = await store.peekRateLimit("k", 1, 60_000);
      expect(peeked).toEqual({ allowed: false, retryAfterSeconds: 15 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("token-failure orphan cleanup (routes)", () => {
  it("create-room ends the room when token creation fails", async () => {
    createLiveKitToken.mockRejectedValueOnce(new Error("livekit down"));
    const { POST } = await import("@/app/api/rooms/route");
    const response = await POST(new Request("http://localhost/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Orphan Room", capacity: 4, hostName: "Host" }),
    }));
    expect(response.status).toBe(500);
    const { roomStore } = await import("@/server/db");
    const room = await roomStore.getRoomByCode("44444-44444");
    expect(room?.status).toBe("ended");
    expect(await roomStore.getActiveParticipants(room!.id)).toHaveLength(0);
  });

  it("join removes the participant when token creation fails", async () => {
    const { roomStore } = await import("@/server/db");
    const code = "55555-66666";
    const { room } = await roomStore.createRoom({
      roomCode: code, title: "Join Orphan", capacity: 4,
      hostName: "Host", sessionSecret: "host-secret",
    }).catch(async () => ({ room: (await roomStore.getRoomByCode(code))! }));
    const before = (await roomStore.getActiveParticipants(room.id)).length;

    createLiveKitToken.mockRejectedValueOnce(new Error("livekit down"));
    const { POST } = await import("@/app/api/rooms/[code]/join/route");
    const response = await POST(
      new Request(`http://localhost/api/rooms/${code}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: "OrphanGuest" }),
      }),
      { params: Promise.resolve({ code }) },
    );
    expect(response.status).toBe(500);
    const after = await roomStore.getActiveParticipants(room.id);
    expect(after).toHaveLength(before);
    expect(after.some((p) => p.displayName === "OrphanGuest")).toBe(false);
  });
});

describe("transfer/leave revoke host resources (routes)", () => {
  it("transfer revokes movie ingress + old host token, flags reconnect", async () => {
    const { roomStore } = await import("@/server/db");
    const code = "77777-88888";
    const created = await roomStore.createRoom({
      roomCode: code, title: "Transfer Room", capacity: 4,
      hostName: "Host", sessionSecret: "host-secret",
    }).catch(() => null);
    const room = created?.room ?? (await roomStore.getRoomByCode(code))!;
    const hostId = created?.hostParticipant.id ?? room.hostParticipantId!;
    const { participant: guest } = await roomStore.joinRoom(room.id, {
      displayName: `Guest${Date.now() % 100000}`, sessionSecret: "g1",
    });

    deleteMovieIngressBestEffort.mockClear();
    revokeLiveKitParticipant.mockClear();
    const { POST } = await import("@/app/api/rooms/[code]/moderate/route");
    const response = await POST(
      new Request(`http://localhost/api/rooms/${code}/moderate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          participantId: hostId,
          sessionSecret: "host-secret",
          action: "transfer_host",
          targetParticipantId: guest.id,
        }),
      }),
      { params: Promise.resolve({ code }) },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.oldHostTokenRevoked).toBe(true);
    expect(body.requiresReconnect).toBe(true);
    expect(deleteMovieIngressBestEffort).toHaveBeenCalledWith(code);
    expect(revokeLiveKitParticipant).toHaveBeenCalledWith(code, hostId);
  });

  it("host leave revokes the movie ingress", async () => {
    const { roomStore } = await import("@/server/db");
    const code = "99999-22222";
    const created = await roomStore.createRoom({
      roomCode: code, title: "Leave Room", capacity: 4,
      hostName: "Host", sessionSecret: "host-secret",
    }).catch(() => null);
    const room = created?.room ?? (await roomStore.getRoomByCode(code))!;
    const hostId = created?.hostParticipant.id ?? room.hostParticipantId!;

    deleteMovieIngressBestEffort.mockClear();
    const { POST } = await import("@/app/api/rooms/[code]/leave/route");
    const response = await POST(
      new Request(`http://localhost/api/rooms/${code}/leave`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ participantId: hostId, sessionSecret: "host-secret" }),
      }),
      { params: Promise.resolve({ code }) },
    );
    expect(response.status).toBe(200);
    expect(deleteMovieIngressBestEffort).toHaveBeenCalledWith(code);
  });
});

describe("docker / migration alignment (static guards)", () => {
  const root = process.cwd();
  const read = (path: string) => readFileSync(join(root, path), "utf8");

  it("Dockerfile copies migrate.ts AND its postgres-url import + migrator", () => {
    const dockerfile = read("Dockerfile");
    expect(dockerfile).toContain("src/server/db/migrate.ts");
    expect(dockerfile).toContain("src/server/db/postgres-url.ts");
    expect(dockerfile).toContain("drizzle-orm/postgres-js/migrator.js");
  });

  it("compose trusts the Caddy X-Real-IP header for rate limiting", () => {
    expect(read("docker-compose.yml")).toContain('TRUST_PROXY: "true"');
  });

  it("drizzle journal lists every migration file in order", () => {
    const journal = JSON.parse(read("drizzle/meta/_journal.json")) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    expect(journal.entries.map((e) => e.tag)).toEqual([
      "0000_initial",
      "0001_mushy_captain_universe",
      "0002_expand_participant_avatar",
      "0003_media_queue",
      "0004_hardening_cleanup",
      "0005_source_type_rls_alignment",
    ]);
    const whens = journal.entries.map((e) => e.when);
    expect([...whens].sort((a, b) => a - b)).toEqual(whens);
    for (const entry of journal.entries) {
      expect(read(`drizzle/${entry.tag}.sql`).length).toBeGreaterThanOrEqual(0);
    }
  });

  it("schema.sql source_type CHECK covers all four source types", () => {
    const schema = read("supabase/schema.sql");
    expect(schema).toContain("'youtube', 'spotify', 'soundcloud', 'direct'");
    expect(schema).not.toContain("IN ('youtube', 'direct')");
  });
});
