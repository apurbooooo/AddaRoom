import { describe, expect, it, vi } from "vitest";

const host = {
  id: "host-1",
  roomId: "room-1",
  displayName: "Host",
  avatar: "cat",
  role: "host",
  sessionSecretHash: "hash",
  joinedAt: new Date(),
  lastSeenAt: new Date(),
  leftAt: null,
  canScreenShare: true,
  isMutedByHost: false,
};
const member = { ...host, id: "member-1", role: "member" };
const room = {
  id: "room-1",
  roomCode: "abcde-fghjk",
  title: "Adda",
  capacity: 4,
  status: "active",
  hostParticipantId: "host-1",
  roomPasswordHash: null,
  createdAt: new Date(),
  expiresAt: new Date(Date.now() + 3600_000),
  settings: { allowScreenShare: true, allowChat: true },
};

vi.mock("@/server/rate-limit", () => ({
  checkEndpointRateLimit: vi.fn().mockResolvedValue({ allowed: true, retryAfterSeconds: 0 }),
  checkRoomJoinAttemptLimit: vi.fn().mockResolvedValue({ allowed: true, retryAfterSeconds: 0 }),
  recordRoomJoinFailure: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/server/db", () => ({
  roomStore: {
    getRoomByCode: vi.fn(async () => room),
    verifyParticipantSession: vi.fn(async (_roomId: string, participantId: string, secret: string) => {
      if (secret !== "good-secret") return null;
      return participantId === "host-1" ? host : member;
    }),
  },
}));

const createMovieIngress = vi.fn(async () => ({
  ingressId: "IN_1",
  rtmpUrl: "rtmps://ingress.example.test/x",
  streamKey: "secret-key",
}));
const deleteMovieIngress = vi.fn(async () => 1);
const getMovieIngressStatus = vi.fn(async () => ({ status: "waiting" as const }));

vi.mock("@/server/livekit", () => ({
  createMovieIngress: (...args: unknown[]) => createMovieIngress(...(args as [])),
  deleteMovieIngress: (...args: unknown[]) => deleteMovieIngress(...(args as [])),
  getMovieIngressStatus: (...args: unknown[]) => getMovieIngressStatus(...(args as [])),
  describeIngressError: () => ({
    code: "INGRESS_FAILED",
    message: "Could not set up the movie stream.",
    status: 502,
  }),
}));

async function post(body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/rooms/[code]/movie-stream/route");
  return POST(
    new Request("http://localhost/api/rooms/abcde-fghjk/movie-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ code: "abcde-fghjk" }) },
  );
}

describe("movie-stream route", () => {
  it("returns the stream key only to the authenticated host", async () => {
    const response = await post({
      participantId: "host-1",
      sessionSecret: "good-secret",
      action: "create",
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      rtmpUrl: "rtmps://ingress.example.test/x",
      streamKey: "secret-key",
    });
    expect(createMovieIngress).toHaveBeenCalledWith("abcde-fghjk");
  });

  it("rejects non-host participants", async () => {
    const response = await post({
      participantId: "member-1",
      sessionSecret: "good-secret",
      action: "create",
    });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects bad sessions", async () => {
    const response = await post({
      participantId: "host-1",
      sessionSecret: "wrong",
      action: "stop",
    });
    expect(response.status).toBe(401);
  });

  it("status never includes the stream key", async () => {
    const response = await post({
      participantId: "host-1",
      sessionSecret: "good-secret",
      action: "status",
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ success: true, status: "waiting" });
    expect(JSON.stringify(body)).not.toContain("secret-key");
  });
});
