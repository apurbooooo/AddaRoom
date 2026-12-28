import { ConnectionQuality } from "livekit-client";
import { ConnectionQualityStatus } from "@/types";

export const NETWORK_TELEMETRY_INTERVAL_MS = 3000;
export const NETWORK_TELEMETRY_MAX_AGE_MS = 10000;
export const NETWORK_RTT_THRESHOLDS_MS = { goodBelow: 150, moderateThrough: 300 } as const;

export interface ValidatedNetworkTelemetry {
  rttMs: number | null;
  sentAt: number;
  packetLossPercent: number | null;
  jitterMs: number | null;
  bitrateKbps: number | null;
  resolution: string | null;
  fps: number | null;
}

function boundedNumber(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max
    ? value
    : null;
}

export function readSelectedPairRtt(report: RTCStatsReport): number | null {
  let selectedPairId: string | undefined;
  report.forEach((stat: any) => {
    if (stat.type === "transport" && stat.selectedCandidatePairId) selectedPairId = stat.selectedCandidatePairId;
  });
  const pairs: any[] = [];
  report.forEach((stat: any) => {
    if (stat.type === "candidate-pair") pairs.push(stat);
  });
  const selected = pairs.find((pair) => pair.id === selectedPairId) ?? pairs.find((pair) => pair.nominated && pair.state === "succeeded");
  const rttMs = typeof selected?.currentRoundTripTime === "number" ? selected.currentRoundTripTime * 1000 : NaN;
  return Number.isFinite(rttMs) && rttMs >= 0 && rttMs <= 60000 ? Math.round(rttMs) : null;
}

export function validateNetworkTelemetry(
  value: unknown,
  now = Date.now(),
): ValidatedNetworkTelemetry | null {
  if (!value || typeof value !== "object") return null;
  const packet = value as Record<string, unknown>;
  if (packet.type !== "network_telemetry" || packet.version !== 1) return null;
  if (typeof packet.sentAt !== "number" || !Number.isFinite(packet.sentAt) || packet.sentAt > now + 2000 || now - packet.sentAt > NETWORK_TELEMETRY_MAX_AGE_MS) return null;
  if (packet.rttMs !== null && (typeof packet.rttMs !== "number" || !Number.isFinite(packet.rttMs) || packet.rttMs < 0 || packet.rttMs > 60000)) return null;
  const resolution =
    typeof packet.resolution === "string" && /^\d{2,5}x\d{2,5}$/.test(packet.resolution)
      ? packet.resolution
      : null;
  return {
    rttMs: packet.rttMs as number | null,
    sentAt: packet.sentAt,
    packetLossPercent: boundedNumber(packet.packetLossPercent, 0, 100),
    jitterMs: boundedNumber(packet.jitterMs, 0, 60000),
    bitrateKbps: boundedNumber(packet.bitrateKbps, 0, 1_000_000),
    resolution,
    fps: boundedNumber(packet.fps, 0, 240),
  };
}

export interface RealtimeNetworkMetrics {
  status: ConnectionQualityStatus;
  rttMs?: number;
  packetLossPercent?: number;
  jitterMs?: number;
  bitrateKbps?: number;
  actualFps?: number;
  actualWidth?: number;
  actualHeight?: number;
}

export function mapLiveKitQuality(quality: ConnectionQuality): ConnectionQualityStatus {
  switch (quality) {
    case ConnectionQuality.Excellent:
      return "excellent";
    case ConnectionQuality.Good:
      return "good";
    case ConnectionQuality.Poor:
      return "poor";
    case ConnectionQuality.Lost:
      return "lost";
    case ConnectionQuality.Unknown:
    default:
      return "unknown";
  }
}

export function getConnectionStatusColor(status: ConnectionQualityStatus): {
  bg: string;
  text: string;
  dot: string;
} {
  switch (status) {
    case "excellent":
      return {
        bg: "bg-brand/10 border-brand/30",
        text: "text-brand",
        dot: "bg-brand",
      };
    case "good":
      return {
        bg: "bg-green-500/10 border-green-500/30",
        text: "text-green-400",
        dot: "bg-green-500",
      };
    case "moderate":
      return {
        bg: "bg-amber-500/10 border-amber-500/30",
        text: "text-amber-400",
        dot: "bg-amber-500",
      };
    case "poor":
    case "lost":
      return {
        bg: "bg-rose-500/10 border-rose-500/30",
        text: "text-rose-400",
        dot: "bg-rose-500",
      };
    case "unknown":
      return {
        bg: "bg-white/5 border-white/10",
        text: "text-gray-400",
        dot: "bg-gray-500",
      };
  }
}


export interface RtcStatsSnapshot {
  rttMs: number | null;
  packetLossPercent: number | null;
  jitterMs: number | null;
  /** Cumulative counters used to derive bitrate between samples. */
  bytesSent: number | null;
  bytesReceived: number | null;
  resolution: string | null;
  fps: number | null;
  sampledAt: number;
}

const emptySnapshot = (sampledAt: number): RtcStatsSnapshot => ({
  rttMs: null,
  packetLossPercent: null,
  jitterMs: null,
  bytesSent: null,
  bytesReceived: null,
  resolution: null,
  fps: null,
  sampledAt,
});

/**
 * Extracts real WebRTC stats from one RTCStatsReport: selected-pair RTT,
 * inbound packet loss + jitter, cumulative byte counters, and the best
 * video resolution/FPS seen (outbound preferred, inbound fallback).
 */
export function extractRtcStats(
  report: RTCStatsReport | null | undefined,
  sampledAt: number = Date.now(),
): RtcStatsSnapshot {
  const snapshot = emptySnapshot(sampledAt);
  if (!report) return snapshot;
  snapshot.rttMs = readSelectedPairRtt(report);

  let packetsReceived = 0;
  let packetsLost = 0;
  let jitterSumMs = 0;
  let jitterCount = 0;
  let bytesSent = 0;
  let bytesReceived = 0;
  let sawOutbound = false;
  let sawInbound = false;
  let outboundVideo: { width: number; height: number; fps: number | null } | null = null;
  let inboundVideo: { width: number; height: number; fps: number | null } | null = null;

  report.forEach((stat: any) => {
    if (stat.type === "inbound-rtp") {
      sawInbound = true;
      if (typeof stat.packetsReceived === "number") packetsReceived += stat.packetsReceived;
      if (typeof stat.packetsLost === "number" && stat.packetsLost > 0) packetsLost += stat.packetsLost;
      if (typeof stat.jitter === "number" && Number.isFinite(stat.jitter)) {
        jitterSumMs += stat.jitter * 1000;
        jitterCount += 1;
      }
      if (typeof stat.bytesReceived === "number") bytesReceived += stat.bytesReceived;
      if (stat.kind === "video" && stat.frameWidth > 0 && stat.frameHeight > 0) {
        const candidate = {
          width: stat.frameWidth,
          height: stat.frameHeight,
          fps: typeof stat.framesPerSecond === "number" ? stat.framesPerSecond : null,
        };
        if (!inboundVideo || candidate.width * candidate.height > inboundVideo.width * inboundVideo.height) {
          inboundVideo = candidate;
        }
      }
    } else if (stat.type === "outbound-rtp") {
      sawOutbound = true;
      if (typeof stat.bytesSent === "number") bytesSent += stat.bytesSent;
      if (stat.kind === "video" && stat.frameWidth > 0 && stat.frameHeight > 0) {
        const candidate = {
          width: stat.frameWidth,
          height: stat.frameHeight,
          fps: typeof stat.framesPerSecond === "number" ? stat.framesPerSecond : null,
        };
        if (!outboundVideo || candidate.width * candidate.height > outboundVideo.width * outboundVideo.height) {
          outboundVideo = candidate;
        }
      }
    }
  });

  const totalPackets = packetsReceived + packetsLost;
  snapshot.packetLossPercent =
    totalPackets > 0 ? Math.round((packetsLost / totalPackets) * 1000) / 10 : null;
  snapshot.jitterMs = jitterCount > 0 ? Math.round(jitterSumMs / jitterCount) : null;
  snapshot.bytesSent = sawOutbound ? bytesSent : null;
  snapshot.bytesReceived = sawInbound ? bytesReceived : null;
  const video = ((): { width: number; height: number; fps: number | null } | null =>
    outboundVideo ?? inboundVideo)();
  if (video) {
    snapshot.resolution = `${video.width}x${video.height}`;
    snapshot.fps = video.fps !== null ? Math.round(video.fps) : null;
  }
  return snapshot;
}

/** Merges publisher + subscriber snapshots (either may be null). */
export function mergeRtcStats(
  a: RtcStatsSnapshot,
  b: RtcStatsSnapshot,
): RtcStatsSnapshot {
  const rtts = [a.rttMs, b.rttMs].filter((v): v is number => v !== null);
  const losses = [a.packetLossPercent, b.packetLossPercent].filter(
    (v): v is number => v !== null,
  );
  const jitters = [a.jitterMs, b.jitterMs].filter((v): v is number => v !== null);
  return {
    rttMs: rtts.length ? Math.round(rtts.reduce((s, v) => s + v, 0) / rtts.length) : null,
    packetLossPercent: losses.length ? Math.max(...losses) : null,
    jitterMs: jitters.length ? Math.round(jitters.reduce((s, v) => s + v, 0) / jitters.length) : null,
    bytesSent: a.bytesSent !== null || b.bytesSent !== null ? (a.bytesSent ?? 0) + (b.bytesSent ?? 0) : null,
    bytesReceived:
      a.bytesReceived !== null || b.bytesReceived !== null
        ? (a.bytesReceived ?? 0) + (b.bytesReceived ?? 0)
        : null,
    resolution: a.resolution ?? b.resolution,
    fps: a.fps ?? b.fps,
    sampledAt: Math.max(a.sampledAt, b.sampledAt),
  };
}

/** Combined send+receive bitrate between two snapshots, kbps. */
export function computeBitrateKbps(
  previous: RtcStatsSnapshot | null,
  current: RtcStatsSnapshot,
): number | null {
  if (!previous) return null;
  const elapsedMs = current.sampledAt - previous.sampledAt;
  if (elapsedMs <= 0) return null;
  let deltaBytes = 0;
  let sawCounter = false;
  if (previous.bytesSent !== null && current.bytesSent !== null && current.bytesSent >= previous.bytesSent) {
    deltaBytes += current.bytesSent - previous.bytesSent;
    sawCounter = true;
  }
  if (
    previous.bytesReceived !== null &&
    current.bytesReceived !== null &&
    current.bytesReceived >= previous.bytesReceived
  ) {
    deltaBytes += current.bytesReceived - previous.bytesReceived;
    sawCounter = true;
  }
  if (!sawCounter) return null;
  return Math.round(((deltaBytes * 8) / elapsedMs) * 1000 / 1000);
}

export interface InboundAudioCounters {
  bytesReceived: number;
  packetsReceived: number;
  packetsLost: number;
  totalAudioEnergy: number | null;
  totalSamplesDuration: number | null;
}

/** Cumulative inbound-audio counters from a receiver stats report
 *  (viewer-side share-audio bitrate/loss diagnostics). */
export function inboundAudioCounters(
  report: RTCStatsReport | null | undefined,
): InboundAudioCounters | null {
  if (!report) return null;
  let found = false;
  const counters: InboundAudioCounters = {
    bytesReceived: 0, packetsReceived: 0, packetsLost: 0,
    totalAudioEnergy: null, totalSamplesDuration: null,
  };
  report.forEach((stat: any) => {
    if (stat.type !== "inbound-rtp" || stat.kind !== "audio") return;
    found = true;
    if (typeof stat.bytesReceived === "number") counters.bytesReceived += stat.bytesReceived;
    if (typeof stat.packetsReceived === "number") counters.packetsReceived += stat.packetsReceived;
    if (typeof stat.packetsLost === "number" && stat.packetsLost > 0) counters.packetsLost += stat.packetsLost;
    if (Number.isFinite(stat.totalAudioEnergy) && Number.isFinite(stat.totalSamplesDuration)) {
      counters.totalAudioEnergy = (counters.totalAudioEnergy ?? 0) + stat.totalAudioEnergy;
      counters.totalSamplesDuration = (counters.totalSamplesDuration ?? 0) + stat.totalSamplesDuration;
    }
  });
  return found ? counters : null;
}

/** Average signal level over the stats interval, independently of RTP bitrate. */
export function inboundAudioSignalDb(previous: InboundAudioCounters, current: InboundAudioCounters): number | null {
  if (previous.totalAudioEnergy === null || current.totalAudioEnergy === null ||
    previous.totalSamplesDuration === null || current.totalSamplesDuration === null) return null;
  const energy = current.totalAudioEnergy - previous.totalAudioEnergy;
  const duration = current.totalSamplesDuration - previous.totalSamplesDuration;
  if (energy < 0 || duration <= 0) return null;
  return Math.round(10 * Math.log10(energy / duration));
}
