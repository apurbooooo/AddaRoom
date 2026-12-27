"use client";

import { useCallback, useEffect, useState } from "react";

export interface DeviceList {
  microphones: MediaDeviceInfo[];
  cameras: MediaDeviceInfo[];
  speakers: MediaDeviceInfo[];
  /** True when the browser supports routing audio to a chosen output. */
  speakerSelectionSupported: boolean;
  refreshDevices: () => Promise<void>;
}

/** Enumerates media devices and keeps the lists fresh on `devicechange`. */
export function useDeviceList(): DeviceList {
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [speakers, setSpeakers] = useState<MediaDeviceInfo[]>([]);

  const speakerSelectionSupported =
    typeof document !== "undefined" &&
    typeof (document.createElement("audio") as HTMLMediaElement & {
      setSinkId?: unknown;
    }).setSinkId === "function";

  const refreshDevices = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setMicrophones(list.filter((device) => device.kind === "audioinput"));
      setCameras(list.filter((device) => device.kind === "videoinput"));
      setSpeakers(list.filter((device) => device.kind === "audiooutput"));
    } catch {
      setMicrophones([]);
      setCameras([]);
      setSpeakers([]);
    }
  }, []);

  useEffect(() => {
    void refreshDevices();
    const handler = () => void refreshDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", handler);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", handler);
  }, [refreshDevices]);

  return { microphones, cameras, speakers, speakerSelectionSupported, refreshDevices };
}
