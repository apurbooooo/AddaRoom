import { describe, expect, it } from "vitest";
import { computeBitrateKbps, extractRtcStats, inboundAudioCounters, inboundAudioSignalDb, mapLiveKitQuality, readSelectedPairRtt, validateNetworkTelemetry } from "@/lib/network-stats";
import { ConnectionQuality } from "livekit-client";

describe("network telemetry", () => {
  it("reads RTT from the selected ICE candidate pair only", () => {
    const report = new Map<string, any>([
      ["transport", { id: "transport", type: "transport", selectedCandidatePairId: "selected" }],
      ["selected", { id: "selected", type: "candidate-pair", currentRoundTripTime: 0.042 }],
      ["other", { id: "other", type: "candidate-pair", nominated: true, state: "succeeded", currentRoundTripTime: 0.5 }],
    ]) as unknown as RTCStatsReport;
    expect(readSelectedPairRtt(report)).toBe(42);
  });

  it("returns unavailable when no selected candidate pair has RTT", () => {
    expect(readSelectedPairRtt(new Map() as unknown as RTCStatsReport)).toBeNull();
  });

  it("accepts valid versioned self-reports and rejects malformed or stale reports", () => {
    const now = 100000;
    expect(validateNetworkTelemetry({ type: "network_telemetry", version: 1, rttMs: 185, sentAt: now }, now)).toEqual({
      rttMs: 185,
      sentAt: now,
      packetLossPercent: null,
      jitterMs: null,
      bitrateKbps: null,
      resolution: null,
      fps: null,
    });
    expect(
      validateNetworkTelemetry(
        {
          type: "network_telemetry",
          version: 1,
          rttMs: 40,
          sentAt: now,
          packetLossPercent: 2.5,
          jitterMs: 8,
          bitrateKbps: 1200,
          resolution: "1280x720",
          fps: 30,
        },
        now,
      ),
    ).toMatchObject({ packetLossPercent: 2.5, jitterMs: 8, bitrateKbps: 1200, resolution: "1280x720", fps: 30 });
    // Out-of-range extras are nulled, not trusted.
    expect(
      validateNetworkTelemetry(
        { type: "network_telemetry", version: 1, rttMs: 40, sentAt: now, packetLossPercent: 900, resolution: "evil" },
        now,
      ),
    ).toMatchObject({ packetLossPercent: null, resolution: null });
    expect(validateNetworkTelemetry({ type: "network_telemetry", version: 2, rttMs: 20, sentAt: now }, now)).toBeNull();
    expect(validateNetworkTelemetry({ type: "network_telemetry", version: 1, rttMs: -1, sentAt: now }, now)).toBeNull();
    expect(validateNetworkTelemetry({ type: "network_telemetry", version: 1, rttMs: 20, sentAt: now - 11000 }, now)).toBeNull();
  });

  it("does not turn unknown LiveKit quality into a good state", () => {
    expect(mapLiveKitQuality(ConnectionQuality.Unknown)).toBe("unknown");
    expect(mapLiveKitQuality(ConnectionQuality.Lost)).toBe("lost");
  });
  it("extracts loss, jitter, resolution and FPS from a stats report", () => {
    const report = new Map<string, any>([
      ["transport", { id: "transport", type: "transport", selectedCandidatePairId: "pair" }],
      ["pair", { id: "pair", type: "candidate-pair", currentRoundTripTime: 0.08 }],
      ["in-audio", { id: "in-audio", type: "inbound-rtp", kind: "audio", packetsReceived: 900, packetsLost: 100, jitter: 0.012, bytesReceived: 50000 }],
      ["out-video", { id: "out-video", type: "outbound-rtp", kind: "video", bytesSent: 250000, frameWidth: 1280, frameHeight: 720, framesPerSecond: 30 }],
    ]) as unknown as RTCStatsReport;
    const snapshot = extractRtcStats(report, 1000);
    expect(snapshot.rttMs).toBe(80);
    expect(snapshot.packetLossPercent).toBe(10);
    expect(snapshot.jitterMs).toBe(12);
    expect(snapshot.resolution).toBe("1280x720");
    expect(snapshot.fps).toBe(30);
    expect(snapshot.bytesSent).toBe(250000);
    expect(snapshot.bytesReceived).toBe(50000);
  });

  it("derives bitrate from cumulative counters between samples", () => {
    const previous = { rttMs: null, packetLossPercent: null, jitterMs: null, bytesSent: 0, bytesReceived: 0, resolution: null, fps: null, sampledAt: 0 };
    const current = { ...previous, bytesSent: 125000, bytesReceived: 125000, sampledAt: 1000 };
    // 250000 bytes in 1s = 2000 kbps.
    expect(computeBitrateKbps(previous, current)).toBe(2000);
    expect(computeBitrateKbps(null, current)).toBeNull();
  });

  it("distinguishes silent packets from audio and from browsers without energy counters", () => {
    const read = (bytesReceived: number, totalAudioEnergy?: number, totalSamplesDuration?: number) =>
      inboundAudioCounters(new Map([["audio", {
        type: "inbound-rtp", kind: "audio", bytesReceived, totalAudioEnergy, totalSamplesDuration,
      }]]) as unknown as RTCStatsReport)!;
    const previous = read(200, 0.05, 1);
    expect(inboundAudioSignalDb(previous, read(400, 0.05, 2))).toBe(-Infinity);
    expect(inboundAudioSignalDb(previous, read(400, 0.06, 2))).toBe(-20);
    expect(inboundAudioSignalDb(previous, read(400))).toBeNull();
    expect(inboundAudioSignalDb(previous, read(5, 0, 0))).toBeNull();
  });
});
