import { describe, it, expect } from "vitest";
import bcrypt from "bcryptjs";
import {
  MemoryRoomStore, RoomLockedError, RoomPasswordError,
  RoomCodeCollisionError, DuplicateDisplayNameError,
} from "../db/room-store";
import { MediaQueueStore, QueueFullError, MAX_QUEUE_ITEMS_PER_ROOM } from "../db/media-queue-store";
import { canControlPlayback } from "../db/media-queue-authorization";
import { postgresSslOption } from "../db/postgres-url";
import { extractYouTubeVideoId, validateDirectMediaUrl } from "@/lib/media-source-validation";
import {
  moderateRoomSchema, setRoomPasswordSchema, joinRoomWithPasswordSchema,
  mediaQueuePlaybackSchema, sessionAuthSchema,
} from "@/lib/validations";
import { getClientIp } from "@/server/rate-limit";
import { serializeParticipant } from "@/server/api-helpers";
import { normalizeRoomCode } from "@/lib/crypto";

async function makeRoom(store: MemoryRoomStore, code = "abcde-fghjk") {
  return store.createRoom({
    roomCode: code, title: "Test Room", capacity: 4,
    hostName: "Host", sessionSecret: "host-secret",
  });
}

describe("host-leave promotion (memory store)", () => {
  it("promotes oldest remaining participant in an active room", async () => {
    const store = new MemoryRoomStore();
    const { room, hostParticipant } = await makeRoom(store);
    const { participant: guest } = await store.joinRoom(room.id, {
      displayName: "Guest", sessionSecret: "g1",
    });
    const result = await store.leaveRoom(hostParticipant.id);
    expect(result.promotedParticipantId).toBe(guest.id);
    expect((await store.getRoomById(room.id))?.hostParticipantId).toBe(guest.id);
    expect((await store.getParticipantById(guest.id))?.role).toBe("host");
    expect((await store.getParticipantById(hostParticipant.id))?.role).toBe("member");
  });

  it("promotes in a LOCKED room too", async () => {
    const store = new MemoryRoomStore();
    const { room, hostParticipant } = await makeRoom(store);
    const { participant: guest } = await store.joinRoom(room.id, {
      displayName: "Guest", sessionSecret: "g1",
    });
    await store.updateRoomLock(room.id, true);
    const result = await store.leaveRoom(hostParticipant.id);
    expect(result.promotedParticipantId).toBe(guest.id);
    expect((await store.getRoomById(room.id))?.status).toBe("locked");
    expect((await store.getParticipantById(guest.id))?.role).toBe("host");
  });

  it("clears host when nobody remains", async () => {
    const store = new MemoryRoomStore();
    const { room, hostParticipant } = await makeRoom(store);
    const result = await store.leaveRoom(hostParticipant.id);
    expect(result.promotedParticipantId).toBeNull();
    expect((await store.getRoomById(room.id))?.hostParticipantId).toBeNull();
  });
});

describe("room password trim + legacy passwords", () => {
  it("verifies with surrounding whitespace trimmed", async () => {
    const store = new MemoryRoomStore();
    const { room } = await makeRoom(store);
    await store.setRoomPassword(room.id, await bcrypt.hash("hunter2", 4));
    expect(await store.verifyRoomPassword(room.id, "  hunter2  ")).toBe(true);
    expect(await store.verifyRoomPassword(room.id, "hunter2")).toBe(true);
    expect(await store.verifyRoomPassword(room.id, " hunter3 ")).toBe(false);
  });

  it("legacy 1-character passwords still verify and join", async () => {
    const store = new MemoryRoomStore();
    const { room } = await makeRoom(store);
    await store.setRoomPassword(room.id, await bcrypt.hash("x", 4));
    expect(await store.verifyRoomPassword(room.id, "x")).toBe(true);
    const { participant } = await store.joinRoom(room.id, {
      displayName: "Guest", sessionSecret: "g1", password: " x ",
    });
    expect(participant.displayName).toBe("Guest");
  });

  it("join enforces password inside the store with distinct codes", async () => {
    const store = new MemoryRoomStore();
    const { room } = await makeRoom(store);
    await store.setRoomPassword(room.id, await bcrypt.hash("hunter2", 4));
    await expect(store.joinRoom(room.id, {
      displayName: "Guest", sessionSecret: "g1",
    })).rejects.toMatchObject({ code: "PASSWORD_REQUIRED" });
    await expect(store.joinRoom(room.id, {
      displayName: "Guest", sessionSecret: "g1", password: "wrong",
    })).rejects.toBeInstanceOf(RoomPasswordError);
  });

  it("locked check happens before password verification", async () => {
    const store = new MemoryRoomStore();
    const { room } = await makeRoom(store);
    await store.setRoomPassword(room.id, await bcrypt.hash("hunter2", 4));
    await store.updateRoomLock(room.id, true);
    await expect(store.joinRoom(room.id, {
      displayName: "Guest", sessionSecret: "g1", password: "wrong",
    })).rejects.toBeInstanceOf(RoomLockedError);
  });

  it("setting a password requires min 4 chars; joining does not", () => {
    const auth = { participantId: "part_1", sessionSecret: "secret" };
    expect(setRoomPasswordSchema.safeParse({ ...auth, password: "abc" }).success).toBe(false);
    expect(setRoomPasswordSchema.safeParse({ ...auth, password: " abcd " }).success).toBe(true);
    expect(setRoomPasswordSchema.safeParse({ ...auth, password: "" }).success).toBe(true); // remove
    expect(setRoomPasswordSchema.safeParse({ ...auth }).success).toBe(true); // remove
    expect(joinRoomWithPasswordSchema.safeParse({ displayName: "G", password: "x" }).success).toBe(true);
  });
});

describe("duplicate display names + code collision", () => {
  it("rejects duplicate active display name case-insensitively", async () => {
    const store = new MemoryRoomStore();
    const { room } = await makeRoom(store);
    await expect(store.joinRoom(room.id, {
      displayName: "  host ", sessionSecret: "g1",
    })).rejects.toBeInstanceOf(DuplicateDisplayNameError);
    // After the original leaves, the name is free again.
    const { participant: guest } = await store.joinRoom(room.id, {
      displayName: "Guest", sessionSecret: "g2",
    });
    await store.leaveRoom(guest.id);
    await expect(store.joinRoom(room.id, {
      displayName: "guest", sessionSecret: "g3",
    })).resolves.toBeTruthy();
  });

  it("rejects duplicate room codes with a collision error", async () => {
    const store = new MemoryRoomStore();
    await makeRoom(store);
    await expect(makeRoom(store)).rejects.toBeInstanceOf(RoomCodeCollisionError);
  });
});

describe("guarded state transitions", () => {
  it("ended room cannot be unlocked, retitled, or re-passworded", async () => {
    const store = new MemoryRoomStore();
    const { room } = await makeRoom(store);
    await store.endRoom(room.id);
    await expect(store.updateRoomLock(room.id, false)).rejects.toThrow();
    await expect(store.updateRoomTitle(room.id, "New Title")).rejects.toThrow();
    await expect(store.setRoomPassword(room.id, "hash")).rejects.toThrow();
    await expect(store.endRoom(room.id)).rejects.toThrow();
    expect((await store.getRoomById(room.id))?.status).toBe("ended");
  });

  it("purgeExpired removes expired rooms and participants", async () => {
    const store = new MemoryRoomStore();
    const { room } = await makeRoom(store);
    const codes = await store.purgeExpired(new Date(Date.now() + 25 * 60 * 60 * 1000));
    expect(codes).toContain(room.roomCode);
    expect(await store.getRoomById(room.id)).toBeNull();
    expect(await store.getActiveParticipants(room.id)).toHaveLength(0);
  });
});

describe("media URL validation", () => {
  it("requires https for direct URLs", () => {
    expect(validateDirectMediaUrl("http://cdn.example.com/v.mp4").ok).toBe(false);
    expect(validateDirectMediaUrl("https://cdn.example.com/v.mp4").ok).toBe(true);
  });

  it("blocks private/loopback/link-local/reserved hosts", () => {
    for (const url of [
      "https://127.0.0.1/v.mp4",
      "https://10.0.0.5/v.mp4",
      "https://172.16.0.1/v.mp4",
      "https://192.168.1.1/v.mp4",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/v.mp4",
      "https://[fe80::1]/v.mp4",
      "https://[fd00::1]/v.mp4",
      "https://localhost/v.mp4",
      "https://nas.local/v.mp4",
      "https://intranet/v.mp4",
      "https://100.64.0.1/v.mp4",
      "https://224.0.0.1/v.mp4",
    ]) {
      expect(validateDirectMediaUrl(url).ok, url).toBe(false);
    }
  });

  it("blocks embedded credentials", () => {
    expect(validateDirectMediaUrl("https://user:pass@cdn.example.com/v.mp4").ok).toBe(false);
  });

  it("exact YouTube host matching", () => {
    expect(extractYouTubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://youtu.be/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://fakeyoutube.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(extractYouTubeVideoId("https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(extractYouTubeVideoId("http://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBeNull();
  });
});

describe("validation strictness", () => {
  it("rejects unknown keys", () => {
    expect(sessionAuthSchema.safeParse({
      participantId: "p", sessionSecret: "s", admin: true,
    }).success).toBe(false);
  });

  it("toggle_screen_share requires explicit boolean (default deny)", () => {
    const base = {
      participantId: "part_host", sessionSecret: "s",
      action: "toggle_screen_share", targetParticipantId: "part_guest",
    };
    expect(moderateRoomSchema.safeParse(base).success).toBe(false);
    expect(moderateRoomSchema.safeParse({ ...base, canScreenShare: false }).success).toBe(true);
  });

  it("playback requires expectedVersion", () => {
    const base = {
      participantId: "p", sessionSecret: "s", action: "play", positionSeconds: 0,
    };
    expect(mediaQueuePlaybackSchema.safeParse(base).success).toBe(false);
    expect(mediaQueuePlaybackSchema.safeParse({ ...base, expectedVersion: 0 }).success).toBe(true);
  });

  it("room code format", () => {
    expect(normalizeRoomCode("ABCDE-FGHJK")).toBe("abcde-fghjk"); // legacy
    expect(normalizeRoomCode("KAP-729")).toBe("kap-729"); // new easy format
    expect(normalizeRoomCode("kap729")).toBe("kap-729");
    expect(normalizeRoomCode("abcde")).toBeNull();
    expect(normalizeRoomCode("abcde-fghj0")).toBeNull(); // 0 not in charset
    expect(normalizeRoomCode("../../etc")).toBeNull();
  });
});

describe("rate-limit IP trust", () => {
  const req = (headers: Record<string, string>) =>
    new Request("http://localhost/api/rooms", { headers });

  it("trusts forwarded headers only on Vercel", () => {
    const r = req({ "x-vercel-forwarded-for": "1.2.3.4, 5.6.7.8", "x-forwarded-for": "9.9.9.9" });
    expect(getClientIp(r, { VERCEL: "1" })).toBe("1.2.3.4");
    expect(getClientIp(r, {})).toBe("unknown-client");
  });

  it("self-hosted: x-real-ip only when TRUST_PROXY=true, x-forwarded-for never", () => {
    const r = req({ "x-real-ip": "1.2.3.4", "x-forwarded-for": "9.9.9.9" });
    expect(getClientIp(r, { TRUST_PROXY: "true" })).toBe("1.2.3.4");
    expect(getClientIp(r, {})).toBe("unknown-client");
    const spoof = req({ "x-forwarded-for": "9.9.9.9" });
    expect(getClientIp(spoof, { TRUST_PROXY: "true" })).toBe("unknown-client");
  });
});

describe("safe participant serialization", () => {
  it("never includes sessionSecretHash", async () => {
    const store = new MemoryRoomStore();
    const { hostParticipant } = await makeRoom(store);
    const serialized = serializeParticipant(hostParticipant);
    expect(serialized).not.toHaveProperty("sessionSecretHash");
    expect(JSON.stringify(serialized)).not.toContain(hostParticipant.sessionSecretHash);
  });
});

describe("media queue store hardening", () => {
  it("adding an item does not hijack current playback", async () => {
    const store = new MediaQueueStore();
    const first = await store.addItem({
      roomCode: "queue-hijack", sourceType: "youtube",
      sourceUrl: "https://youtu.be/dQw4w9WgXcQ", title: "One", ownerParticipantId: "owner-a",
    });
    await store.addItem({
      roomCode: "queue-hijack", sourceType: "youtube",
      sourceUrl: "https://youtu.be/dQw4w9WgXcQ", title: "Two", ownerParticipantId: "owner-b",
    });
    const snapshot = await store.getSnapshot("queue-hijack");
    expect(snapshot.playback?.currentItemId).toBe(first.id);
  });

  it("enforces the per-room queue cap", async () => {
    const store = new MediaQueueStore();
    for (let i = 0; i < MAX_QUEUE_ITEMS_PER_ROOM; i++) {
      await store.addItem({
        roomCode: "queue-cap", sourceType: "youtube",
        sourceUrl: "https://youtu.be/dQw4w9WgXcQ", title: `Item ${i}`, ownerParticipantId: "owner",
      });
    }
    await expect(store.addItem({
      roomCode: "queue-cap", sourceType: "youtube",
      sourceUrl: "https://youtu.be/dQw4w9WgXcQ", title: "Overflow", ownerParticipantId: "owner",
    })).rejects.toBeInstanceOf(QueueFullError);
  });

  it("playback control is host or current-item owner only", () => {
    const host = { id: "host", role: "host" as const, roomId: "r", leftAt: null };
    const owner = { id: "owner", role: "member" as const, roomId: "r", leftAt: null };
    const other = { id: "other", role: "member" as const, roomId: "r", leftAt: null };
    expect(canControlPlayback(host, "owner")).toBe(true);
    expect(canControlPlayback(owner, "owner")).toBe(true);
    expect(canControlPlayback(other, "owner")).toBe(false);
    expect(canControlPlayback(other, null)).toBe(false);
    expect(canControlPlayback(host, null)).toBe(true);
  });
});

describe("postgres TLS policy", () => {
  it("requires VERIFIED TLS for remote hosts; sslmode=disable is rejected", () => {
    expect(postgresSslOption("postgres://u:p@db.example.com:5432/app", {}))
      .toEqual({ rejectUnauthorized: true });
    expect(postgresSslOption("postgres://u:p@db.example.com:5432/app?sslmode=require", {}))
      .toEqual({ rejectUnauthorized: true });
    expect(() =>
      postgresSslOption("postgres://u:p@db.example.com:5432/app?sslmode=disable", {}),
    ).toThrow(/sslmode=disable is not allowed/);
  });

  it("allows plaintext only for local/compose hosts", () => {
    expect(postgresSslOption("postgres://u:p@localhost:5432/app", {})).toBeUndefined();
    expect(postgresSslOption("postgres://u:p@127.0.0.1:5432/app", {})).toBeUndefined();
    // docker-compose service name (private network, plain postgres image).
    expect(postgresSslOption("postgres://u:p@postgres:5432/app", {})).toBeUndefined();
    expect(postgresSslOption("postgres://u:p@localhost:5432/app?sslmode=disable", {}))
      .toBeUndefined();
    // Explicit TLS request on a local host is honoured (verified).
    expect(postgresSslOption("postgres://u:p@localhost:5432/app?sslmode=verify-full", {}))
      .toEqual({ rejectUnauthorized: true });
  });

  it("Supabase hosts use encrypted unverified TLS without CA, verified with CA", () => {
    expect(postgresSslOption("postgres://u:p@aws-0-ap-northeast-2.pooler.supabase.com:6543/postgres", {}))
      .toEqual({ rejectUnauthorized: false });
    expect(postgresSslOption("postgres://u:p@db.abc.supabase.com:5432/postgres", {}))
      .toEqual({ rejectUnauthorized: false });
    const pem = "-----BEGIN CERTIFICATE-----\\nMIIB\\n-----END CERTIFICATE-----";
    expect(postgresSslOption("postgres://u:p@aws-0-ap-northeast-2.pooler.supabase.com:6543/postgres", { DATABASE_SSL_CA: pem }))
      .toEqual({ rejectUnauthorized: true, ca: pem.replace(/\\n/g, "\n") });
    // Lookalike hosts do NOT get the fallback.
    expect(postgresSslOption("postgres://u:p@evil-supabase.com.evil.com/app", {}))
      .toEqual({ rejectUnauthorized: true });
  });

  it("uses DATABASE_SSL_CA for providers with a private CA", () => {
    const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
    expect(postgresSslOption("postgres://u:p@db.example.com/app", { DATABASE_SSL_CA: pem }))
      .toEqual({ rejectUnauthorized: true, ca: pem.replace(/\\n/g, "\n") });
  });
});

describe("public room lookup contract", () => {
  it("GET /api/rooms/[code] returns only minimal fields, no roster", async () => {
    const { roomStore } = await import("@/server/db");
    const code = "zzzzz-yyyyy".replace(/z/g, "2").replace(/y/g, "3"); // 22222-33333
    await roomStore.createRoom({
      roomCode: code, title: "Public Lookup", capacity: 4,
      hostName: "Secret Host Name", sessionSecret: "host-secret",
    }).catch(() => undefined); // may exist if re-run in same process
    const { GET } = await import("@/app/api/rooms/[code]/route");
    const response = await GET(
      new Request(`http://localhost/api/rooms/${code}`),
      { params: Promise.resolve({ code }) },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const data = await response.json();
    expect(Object.keys(data.room).sort()).toEqual([
      "capacity", "code", "createdAt", "expiresAt", "hasPassword",
      "participantCount", "status", "title",
    ]);
    expect(JSON.stringify(data)).not.toContain("Secret Host Name");
    expect(JSON.stringify(data)).not.toContain("sessionSecretHash");
  });

  it("GET unknown/malformed code returns ROOM_NOT_FOUND error shape", async () => {
    const { GET } = await import("@/app/api/rooms/[code]/route");
    const response = await GET(
      new Request("http://localhost/api/rooms/not-a-code"),
      { params: Promise.resolve({ code: "not-a-code" }) },
    );
    expect(response.status).toBe(404);
    const data = await response.json();
    expect(data.error).toBe("ROOM_NOT_FOUND");
    expect(data.code).toBe("ROOM_NOT_FOUND");
    expect(typeof data.message).toBe("string");
  });
});
