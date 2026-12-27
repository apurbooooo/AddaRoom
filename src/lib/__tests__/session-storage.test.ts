import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SESSION_TTL_MS,
  clearRoomSession,
  getRoomSession,
  saveRoomSession,
  validateClientSession,
} from "@/lib/session-storage";
import { ClientSession } from "@/types";

const validSession: ClientSession = {
  roomId: "room_1",
  roomCode: "abcde-fghij",
  participantId: "part_1",
  sessionSecret: "secret-value",
  displayName: "Rahim",
  avatar: "astro-cat",
  role: "host",
};

describe("validateClientSession", () => {
  it("accepts a well-formed session and strips unknown fields", () => {
    const result = validateClientSession({ ...validSession, evil: "<script>" });
    expect(result).toEqual(validSession);
  });

  it("rejects corrupt shapes instead of casting blindly", () => {
    expect(validateClientSession(null)).toBeNull();
    expect(validateClientSession("nope")).toBeNull();
    expect(validateClientSession([])).toBeNull();
    expect(validateClientSession({ ...validSession, role: "admin" })).toBeNull();
    expect(validateClientSession({ ...validSession, sessionSecret: 42 })).toBeNull();
    expect(validateClientSession({ ...validSession, displayName: "" })).toBeNull();
    expect(
      validateClientSession({ ...validSession, displayName: "x".repeat(500) }),
    ).toBeNull();
  });

  it("rejects a session stored for a different room", () => {
    expect(validateClientSession(validSession, "zzzzz-zzzzz")).toBeNull();
    expect(validateClientSession(validSession, "ABCDE-FGHIJ")).toEqual(validSession);
  });

  it("drops expired sessions and malformed expiry values", () => {
    const now = 1_000_000;
    expect(validateClientSession({ ...validSession, expiresAt: now - 1 }, undefined, now)).toBeNull();
    expect(validateClientSession({ ...validSession, expiresAt: "soon" }, undefined, now)).toBeNull();
    expect(
      validateClientSession({ ...validSession, expiresAt: now + 1000 }, undefined, now),
    ).toEqual({ ...validSession, expiresAt: now + 1000 });
  });

  it("accepts legacy sessions without expiry (stamped on next save)", () => {
    expect(validateClientSession(validSession)).toEqual(validSession);
  });
});

describe("session storage round-trip", () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("saves with an expiry and reads back", () => {
    const before = Date.now();
    saveRoomSession(validSession);
    const loaded = getRoomSession("ABCDE-FGHIJ");
    expect(loaded?.participantId).toBe("part_1");
    expect(loaded?.expiresAt).toBeGreaterThanOrEqual(before + SESSION_TTL_MS - 1000);
  });

  it("does not crash on corrupt JSON and clears the entry", () => {
    store.set("addaroom_session_abcde-fghij", "{not json");
    expect(getRoomSession("abcde-fghij")).toBeNull();
    expect(store.has("addaroom_session_abcde-fghij")).toBe(false);
  });

  it("clears expired entries on read", () => {
    store.set(
      "addaroom_session_abcde-fghij",
      JSON.stringify({ ...validSession, expiresAt: Date.now() - 1000 }),
    );
    expect(getRoomSession("abcde-fghij")).toBeNull();
    expect(store.has("addaroom_session_abcde-fghij")).toBe(false);
  });

  it("clearRoomSession removes the entry", () => {
    saveRoomSession(validSession);
    clearRoomSession("abcde-fghij");
    expect(getRoomSession("abcde-fghij")).toBeNull();
  });
});
