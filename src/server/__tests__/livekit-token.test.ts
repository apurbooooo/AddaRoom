import { describe, it, expect } from "vitest";
import { createLiveKitToken, getParticipantTrackSources } from "@/server/livekit";
import { TrackSource } from "livekit-server-sdk";

function payload(jwt: string) {
  return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());
}
describe("LiveKit token grants", () => {
  it("mints 2h host token scoped to room/identity", async () => {
    const jwt = await createLiveKitToken({ roomCode: "abcde-fghij", participantId: "p1", participantName: "Host", isHost: true });
    const p = payload(jwt);
    expect(p.sub).toBe("p1");
    expect(p.exp - Math.floor(Date.now()/1000)).toBeGreaterThan(7100);
    expect(p.exp - Math.floor(Date.now()/1000)).toBeLessThanOrEqual(7200);
    expect(p.video.room).toBe("abcde-fghij");
    expect(p.video.roomAdmin).toBe(true);
  });
  it("muted guest loses only microphone source, keeps camera", async () => {
    const jwt = await createLiveKitToken({ roomCode: "abcde-fghij", participantId: "p2", participantName: "Guest", isHost: false, isMutedByHost: true });
    const p = payload(jwt);
    expect(p.video.roomAdmin).toBeFalsy();
    const sources = getParticipantTrackSources({ canScreenShare: true, isMutedByHost: true });
    expect(sources).not.toContain(TrackSource.MICROPHONE);
    expect(sources).toContain(TrackSource.CAMERA);
  });
  it("allowChat=false removes data publish", async () => {
    const jwt = await createLiveKitToken({ roomCode: "abcde-fghij", participantId: "p3", participantName: "Guest", isHost: false, allowChat: false });
    expect(payload(jwt).video.canPublishData).toBe(false);
  });
});
