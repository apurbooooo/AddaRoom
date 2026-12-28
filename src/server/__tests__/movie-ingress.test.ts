import { describe, expect, it, vi } from "vitest";
import { IngressInput, TrackSource, type IngressInfo } from "livekit-server-sdk";
import {
  buildMovieIngressOptions,
  createMovieIngress,
  deleteMovieIngress,
  describeIngressError,
  getMovieIngressStatus,
  pruneStaleMovieIngresses,
  type MovieIngressClient,
} from "@/server/livekit";

function fakeIngress(partial: Record<string, unknown>): IngressInfo {
  return {
    ingressId: "IN_1",
    name: "addaroom-movie-abcde-fghjk",
    roomName: "abcde-fghjk",
    participantIdentity: "addaroom-movie",
    url: "rtmps://ingress.example.test/x",
    streamKey: "secret-key",
    state: undefined,
    ...partial,
  } as unknown as IngressInfo;
}

function fakeClient(existing: IngressInfo[]): MovieIngressClient & {
  deleted: string[];
  created: unknown[];
} {
  const deleted: string[] = [];
  const created: unknown[] = [];
  return {
    deleted,
    created,
    listIngress: vi.fn(async (opts?: { roomName?: string }) =>
      opts?.roomName ? existing.filter((ingress) => ingress.roomName === opts.roomName) : existing,
    ),
    deleteIngress: vi.fn(async (id: string) => {
      deleted.push(id);
      return fakeIngress({ ingressId: id });
    }),
    createIngress: vi.fn(async (inputType: IngressInput, opts: unknown) => {
      created.push([inputType, opts]);
      return fakeIngress({});
    }),
  } as MovieIngressClient & { deleted: string[]; created: unknown[] };
}

describe("movie ingress options", () => {
  it("publishes screen-share-source tracks as the movie participant", () => {
    const options = buildMovieIngressOptions("abcde-fghjk");
    expect(options.roomName).toBe("abcde-fghjk");
    expect(options.participantIdentity).toBe("addaroom-movie");
    expect(options.participantName).toBe("🎬 Movie");
    expect(options.enableTranscoding).toBe(true);
    expect(options.video?.source).toBe(TrackSource.SCREEN_SHARE);
    expect(options.audio?.source).toBe(TrackSource.SCREEN_SHARE_AUDIO);
    const video = options.video?.encodingOptions;
    expect(video?.case).toBe("options");
    if (video?.case === "options") {
      expect(video.value.frameRate).toBe(30);
      expect(video.value.layers.map((layer) => layer.bitrate)).toEqual([7_000_000, 2_500_000, 600_000]);
    }
    const audio = options.audio?.encodingOptions;
    expect(audio?.case).toBe("options");
    if (audio?.case === "options") {
      expect(audio.value.channels).toBe(2);
      expect(audio.value.bitrate).toBe(160_000);
      expect(audio.value.disableDtx).toBe(true);
    }
  });
});

describe("createMovieIngress", () => {
  it("deletes existing ingresses for the room before creating", async () => {
    const client = fakeClient([fakeIngress({ ingressId: "IN_old" })]);
    const created = await createMovieIngress("abcde-fghjk", client);
    expect(client.deleted).toEqual(["IN_old"]);
    expect(created).toEqual({
      ingressId: "IN_1",
      rtmpUrl: "rtmps://ingress.example.test/x",
      streamKey: "secret-key",
    });
    expect(client.created[0]).toMatchObject([IngressInput.RTMP_INPUT, { roomName: "abcde-fghjk" }]);
  });

  it("falls back to preset encoding when custom options are rejected", async () => {
    const client = fakeClient([]);
    let calls = 0;
    client.createIngress = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("invalid argument: encoding options unsupported");
      return fakeIngress({});
    }) as MovieIngressClient["createIngress"];
    await createMovieIngress("abcde-fghjk", client);
    expect(calls).toBe(2);
  });

  it("prunes only provably stale other-room ingresses (griefing guard)", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const client = fakeClient([
      // Own room: always replaced.
      fakeIngress({ ingressId: "IN_own" }),
      // Own room but not a movie ingress: never touched.
      fakeIngress({ ingressId: "IN_own_foreign", name: "someone-else", participantIdentity: "other", state: { status: 0, updatedAt: BigInt(nowSec - 7200) } }),
      // Other room, error state but young: kept (host may be retrying).
      fakeIngress({ ingressId: "IN_error_young", roomName: "other-room", state: { status: 3, updatedAt: BigInt(nowSec) } }),
      // Other room, error state and stale: orphan, pruned.
      fakeIngress({ ingressId: "IN_error_stale", roomName: "other-room", state: { status: 3, updatedAt: BigInt(nowSec - 3600) } }),
      // Other room, inactive for an hour: orphan, pruned.
      fakeIngress({ ingressId: "IN_stale", roomName: "other-room", state: { status: 0, updatedAt: BigInt(nowSec - 3600) } }),
      // Other room, actively publishing: never touched, however old.
      fakeIngress({ ingressId: "IN_live", roomName: "other-room", state: { status: 2, updatedAt: BigInt(nowSec - 7200) } }),
      // Other room, just created and waiting for ffmpeg: kept.
      fakeIngress({ ingressId: "IN_young", roomName: "other-room", state: { status: 0, updatedAt: BigInt(nowSec - 60) } }),
      // Other room, unknown age: kept (cannot prove it is stale).
      fakeIngress({ ingressId: "IN_unknown_age", roomName: "other-room", state: { status: 0 } }),
      // Not ours: never touched.
      fakeIngress({ ingressId: "IN_foreign", roomName: "other-room", name: "someone-else", participantIdentity: "other", state: { status: 4, updatedAt: BigInt(nowSec - 7200) } }),
    ]);
    await createMovieIngress("abcde-fghjk", client);
    expect(client.deleted.sort()).toEqual(["IN_error_stale", "IN_own", "IN_stale"]);
  });

  it("retries once on ingress limit exceeded without sacrificing young/live ingresses", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const client = fakeClient([
      fakeIngress({ ingressId: "IN_young", roomName: "other-room", state: { status: 0, updatedAt: BigInt(nowSec - 60) } }),
      fakeIngress({ ingressId: "IN_live", roomName: "other-room", state: { status: 2, updatedAt: BigInt(nowSec - 60) } }),
      fakeIngress({ ingressId: "IN_stale", roomName: "other-room", state: { status: 0, updatedAt: BigInt(nowSec - 3600) } }),
    ]);
    let calls = 0;
    client.createIngress = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("total ingress object limit exceeded, delete an existing ingress first");
      return fakeIngress({});
    }) as MovieIngressClient["createIngress"];
    const created = await createMovieIngress("abcde-fghjk", client);
    expect(calls).toBe(2);
    expect(created.ingressId).toBe("IN_1");
    // Only the provably stale orphan is pruned (once before create, once
    // on the limit retry — the fake list never shrinks); young waiting and
    // live streams in other rooms are never sacrificed to make room.
    expect(client.deleted).toEqual(["IN_stale", "IN_stale"]);
  });

  it("does not retry auth/enablement errors", async () => {
    const client = fakeClient([]);
    client.createIngress = vi.fn(async () => {
      throw new Error("ingress is not enabled for this project");
    }) as MovieIngressClient["createIngress"];
    await expect(createMovieIngress("abcde-fghjk", client)).rejects.toThrow(/not enabled/);
  });
});

describe("deleteMovieIngress / status", () => {
  it("only deletes the movie ingress", async () => {
    const client = fakeClient([
      fakeIngress({ ingressId: "IN_movie" }),
      fakeIngress({ ingressId: "IN_other", participantIdentity: "someone-else" }),
    ]);
    await expect(deleteMovieIngress("abcde-fghjk", client)).resolves.toBe(1);
    expect(client.deleted).toEqual(["IN_movie"]);
  });

  it("maps ingress state to UI status without exposing the key", async () => {
    const waiting = fakeClient([fakeIngress({ state: { status: 0 } })]);
    await expect(getMovieIngressStatus("abcde-fghjk", waiting)).resolves.toEqual({ status: "waiting" });
    const streaming = fakeClient([fakeIngress({ state: { status: 2 } })]);
    await expect(getMovieIngressStatus("abcde-fghjk", streaming)).resolves.toEqual({ status: "streaming" });
    const none = fakeClient([]);
    await expect(getMovieIngressStatus("abcde-fghjk", none)).resolves.toEqual({ status: "none" });
  });
});

describe("pruneStaleMovieIngresses", () => {
  it("never sacrifices young waiting ingresses, however many there are", async () => {
    const now = Date.now();
    const nowSec = Math.floor(now / 1000);
    const waiting = Array.from({ length: 12 }, (_, i) =>
      fakeIngress({
        ingressId: `IN_wait_${i}`,
        roomName: `room-${i}`,
        state: { status: 0, updatedAt: BigInt(nowSec - (12 - i) * 30) },
      }),
    );
    const client = fakeClient(waiting);
    const deleted = await pruneStaleMovieIngresses("abcde-fghjk", client, { now });
    expect(deleted).toBe(0);
    expect(client.deleted).toEqual([]);
  });
});

describe("describeIngressError", () => {
  it("explains the ingress limit specifically", () => {
    const described = describeIngressError(
      new Error("total ingress object limit exceeded, delete an existing ingress first"),
    );
    expect(described.code).toBe("INGRESS_LIMIT");
    expect(described.message).toContain("cleaned up");
  });

  it("explains ingress not being enabled", () => {
    const described = describeIngressError(new Error("ingress not enabled"));
    expect(described.code).toBe("INGRESS_NOT_ENABLED");
    expect(described.message).toContain("Enable Ingress");
  });

  it("never echoes raw errors", () => {
    const described = describeIngressError(new Error("boom secret-key"));
    expect(described.message).not.toContain("secret-key");
  });
});
