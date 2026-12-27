"use client";

/**
 * Device preferences shared between the pre-join UI (writer) and the room
 * (reader + writer when switching devices in-room).
 * Contract: localStorage key `addaroom-device-prefs`, JSON
 * `{ micId?: string, cameraId?: string, speakerId?: string }`.
 */
export const DEVICE_PREFS_KEY = "addaroom-device-prefs";

export interface DevicePrefs {
  micId?: string;
  cameraId?: string;
  speakerId?: string;
}

function cleanId(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 512
    ? value
    : undefined;
}

export function parseDevicePrefs(raw: string | null): DevicePrefs {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    const prefs: DevicePrefs = {};
    const micId = cleanId(record.micId);
    const cameraId = cleanId(record.cameraId);
    const speakerId = cleanId(record.speakerId);
    if (micId) prefs.micId = micId;
    if (cameraId) prefs.cameraId = cameraId;
    if (speakerId) prefs.speakerId = speakerId;
    return prefs;
  } catch {
    return {};
  }
}

export function readDevicePrefs(): DevicePrefs {
  if (typeof window === "undefined") return {};
  try {
    return parseDevicePrefs(localStorage.getItem(DEVICE_PREFS_KEY));
  } catch {
    return {};
  }
}

/** Merges a patch into the stored prefs; empty-string values clear a field. */
export function writeDevicePrefs(patch: Partial<DevicePrefs>): DevicePrefs {
  const next: DevicePrefs = { ...readDevicePrefs() };
  (Object.keys(patch) as (keyof DevicePrefs)[]).forEach((key) => {
    const value = patch[key];
    if (value) next[key] = value;
    else delete next[key];
  });
  if (typeof window !== "undefined") {
    try {
      localStorage.setItem(DEVICE_PREFS_KEY, JSON.stringify(next));
    } catch {}
  }
  return next;
}
