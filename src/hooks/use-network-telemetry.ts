"use client";

import { useEffect, useState } from "react";
import { ConnectionQuality, Room, RoomEvent } from "livekit-client";
import { ConnectionQualityStatus } from "@/types";
import {
  NETWORK_TELEMETRY_INTERVAL_MS,
  NETWORK_TELEMETRY_MAX_AGE_MS,
  computeBitrateKbps,
  extractRtcStats,
  mergeRtcStats,
  validateNetworkTelemetry,
  mapLiveKitQuality,
  RtcStatsSnapshot,
} from "@/lib/network-stats";

export interface ParticipantNetworkTelemetry {
  rttMs: number | null;
  updatedAt: number;
  quality: ConnectionQualityStatus;
  packetLossPercent: number | null;
  jitterMs: number | null;
  bitrateKbps: number | null;
  resolution: string | null;
  fps: number | null;
}

/**
 * Shares each participant's measured WebRTC stats to the LiveKit SFU
 * (RTT, packet loss, jitter, bitrate, resolution, FPS), never peer-to-peer.
 * Remote values are self-reported but range-validated and sender-checked.
 */
export function useNetworkTelemetry(room?: Room) {
  const [metrics, setMetrics] = useState<Record<string, ParticipantNetworkTelemetry>>({});

  useEffect(() => {
    if (!room) {
      setMetrics({});
      return;
    }
    let active = true;
    const lastAcceptedAt = new Map<string, number>();
    let previousSnapshot: RtcStatsSnapshot | null = null;
    const localId = room.localParticipant.identity;

    const handleData = (
      payload: Uint8Array,
      sender?: { identity?: string },
      _kind?: unknown,
      _topic?: string,
      _encryptionType?: unknown,
      participantIdentity?: string,
    ) => {
      const senderId = sender?.identity?.trim() || participantIdentity?.trim();
      if (!senderId || senderId === localId) return;
      if (sender?.identity && participantIdentity && sender.identity !== participantIdentity) return;
      let packet: unknown;
      try {
        packet = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        return;
      }
      const telemetry = validateNetworkTelemetry(packet);
      if (!telemetry) return;
      const now = Date.now();
      const last = lastAcceptedAt.get(senderId) ?? 0;
      if (now - last < 2000) return;
      lastAcceptedAt.set(senderId, now);
      const participant = room.remoteParticipants.get(senderId);
      setMetrics((previous) => ({
        ...previous,
        [senderId]: {
          rttMs: telemetry.rttMs,
          updatedAt: telemetry.sentAt,
          quality: mapLiveKitQuality(participant?.connectionQuality ?? ConnectionQuality.Unknown),
          packetLossPercent: telemetry.packetLossPercent,
          jitterMs: telemetry.jitterMs,
          bitrateKbps: telemetry.bitrateKbps,
          resolution: telemetry.resolution,
          fps: telemetry.fps,
        },
      }));
    };
    room.on(RoomEvent.DataReceived, handleData);

    const handleParticipantDisconnected = (participant?: { identity?: string }) => {
      if (!participant?.identity) return;
      lastAcceptedAt.delete(participant.identity);
      setMetrics((previous) => {
        if (!(participant.identity! in previous)) return previous;
        const next = { ...previous };
        delete next[participant.identity!];
        return next;
      });
    };
    room.on(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);

    const sendMetric = async () => {
      try {
        const transports = room.engine.pcManager;
        const [publisherReport, subscriberReport] = await Promise.all([
          transports?.publisher.getStats(),
          transports?.subscriber?.getStats(),
        ]);
        const sampledAt = Date.now();
        const snapshot = mergeRtcStats(
          extractRtcStats(publisherReport, sampledAt),
          extractRtcStats(subscriberReport, sampledAt),
        );
        const bitrateKbps = computeBitrateKbps(previousSnapshot, snapshot);
        previousSnapshot = snapshot;
        if (!active) return;

        const local: ParticipantNetworkTelemetry = {
          rttMs: snapshot.rttMs,
          updatedAt: sampledAt,
          quality: mapLiveKitQuality(room.localParticipant.connectionQuality),
          packetLossPercent: snapshot.packetLossPercent,
          jitterMs: snapshot.jitterMs,
          bitrateKbps,
          resolution: snapshot.resolution,
          fps: snapshot.fps,
        };
        setMetrics((previous) => ({ ...previous, [localId]: local }));

        const bytes = new TextEncoder().encode(
          JSON.stringify({
            type: "network_telemetry",
            version: 1,
            rttMs: local.rttMs,
            sentAt: sampledAt,
            packetLossPercent: local.packetLossPercent,
            jitterMs: local.jitterMs,
            bitrateKbps: local.bitrateKbps,
            resolution: local.resolution,
            fps: local.fps,
          }),
        );
        await room.localParticipant.publishData(bytes, { reliable: false });
      } catch {
        // Stats are unavailable during reconnects; the current reading will expire.
      }
    };

    void sendMetric();
    const timer = setInterval(() => {
      void sendMetric();
      const cutoff = Date.now() - NETWORK_TELEMETRY_MAX_AGE_MS;
      setMetrics((previous) => {
        const entries = Object.entries(previous).filter(([, value]) => value.updatedAt >= cutoff);
        return entries.length === Object.keys(previous).length
          ? previous
          : Object.fromEntries(entries);
      });
    }, NETWORK_TELEMETRY_INTERVAL_MS);

    return () => {
      active = false;
      clearInterval(timer);
      room.off(RoomEvent.DataReceived, handleData);
      room.off(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
    };
  }, [room]);

  return metrics;
}
