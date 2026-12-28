"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CameraOff, Mic, MicOff, ChevronDown, AlertCircle, Loader2 } from "lucide-react";
import { AvatarPortrait } from "@/components/avatar/avatar-portrait";
import { DEFAULT_AVATAR_ID, getSavedAvatarId } from "@/lib/avatar-catalog";
import { useModalDialog } from "@/components/ui/use-modal-dialog";
import { micCaptureProcessing } from "@/lib/krisp";

interface PreJoinPreviewProps {
  displayName: string;
  roomTitle: string;
  onJoin: (cameraEnabled: boolean, micEnabled: boolean) => void;
  onCancel?: () => void;
}

export interface DevicePrefs {
  micId?: string;
  cameraId?: string;
  speakerId?: string;
}

export const DEVICE_PREFS_KEY = "addaroom-device-prefs";

function readDevicePrefs(): DevicePrefs {
  try {
    const raw = localStorage.getItem(DEVICE_PREFS_KEY);
    const parsed = raw ? (JSON.parse(raw) as DevicePrefs) : {};
    return {
      micId: typeof parsed.micId === "string" ? parsed.micId : undefined,
      cameraId: typeof parsed.cameraId === "string" ? parsed.cameraId : undefined,
      speakerId: typeof parsed.speakerId === "string" ? parsed.speakerId : undefined,
    };
  } catch {
    return {};
  }
}

function writeDevicePrefs(prefs: DevicePrefs) {
  try {
    localStorage.setItem(DEVICE_PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}

export function PreJoinPreview({ displayName, roomTitle, onJoin, onCancel }: PreJoinPreviewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const videoStreamRef = useRef<MediaStream | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const generationRef = useRef({ camera: 0, mic: 0 });
  const joinedRef = useRef(false);

  // Privacy first: both devices start OFF and no permission is requested
  // until the user explicitly toggles one on.
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [micEnabled, setMicEnabled] = useState(false);
  const [pending, setPending] = useState<{ camera: boolean; mic: boolean }>({ camera: false, mic: false });
  const [micLevel, setMicLevel] = useState(0);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [speakers, setSpeakers] = useState<MediaDeviceInfo[]>([]);
  const [selectedCamera, setSelectedCamera] = useState<string>(() => readDevicePrefs().cameraId ?? "");
  const [selectedMic, setSelectedMic] = useState<string>(() => readDevicePrefs().micId ?? "");
  const [selectedSpeaker, setSelectedSpeaker] = useState<string>(() => readDevicePrefs().speakerId ?? "");

  const refreshDevices = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setCameras(devices.filter((d) => d.kind === "videoinput"));
      setMics(devices.filter((d) => d.kind === "audioinput"));
      setSpeakers(devices.filter((d) => d.kind === "audiooutput"));
    } catch {}
  }, []);

  useEffect(() => {
    // Enumerating does not prompt for permission; labels may stay blank
    // until the user enables a device.
    void refreshDevices();
    const onDeviceChange = () => void refreshDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", onDeviceChange);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", onDeviceChange);
  }, [refreshDevices]);

  const persistPrefs = useCallback((next: Partial<DevicePrefs>) => {
    writeDevicePrefs({ ...readDevicePrefs(), ...next });
  }, []);

  const stopCamera = useCallback(() => {
    generationRef.current.camera += 1;
    videoStreamRef.current?.getTracks().forEach((t) => t.stop());
    videoStreamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraEnabled(false);
  }, []);

  const stopMic = useCallback(() => {
    generationRef.current.mic += 1;
    audioStreamRef.current?.getTracks().forEach((t) => t.stop());
    audioStreamRef.current = null;
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    animFrameRef.current = null;
    audioContextRef.current?.close().catch(() => {});
    audioContextRef.current = null;
    setMicLevel(0);
    setMicEnabled(false);
  }, []);

  const stopAll = useCallback(() => {
    stopCamera();
    stopMic();
  }, [stopCamera, stopMic]);

  useEffect(() => stopAll, [stopAll]);

  const handleCancel = useCallback(() => {
    stopAll();
    onCancel?.();
  }, [stopAll, onCancel]);

  const modal = useModalDialog(true, handleCancel);

  const describeError = (kind: "camera" | "microphone", err: any) =>
    err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError"
      ? `${kind === "camera" ? "Camera" : "Microphone"} permission was denied. Enable access in browser settings, or join without it.`
      : err?.name === "NotFoundError" || err?.name === "OverconstrainedError"
        ? `The selected ${kind} is unavailable. Choose another device or join without it.`
        : `Your ${kind} could not start. You can still join and retry from the room controls.`;

  const startCamera = async (deviceId: string) => {
    const generation = ++generationRef.current.camera;
    setPending((p) => ({ ...p, camera: true }));
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: "user" },
        audio: false,
      });
      if (generation !== generationRef.current.camera) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      videoStreamRef.current?.getTracks().forEach((t) => t.stop());
      videoStreamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      setCameraEnabled(true);
      setPermissionError(null);
      void refreshDevices();
    } catch (err: any) {
      if (generation === generationRef.current.camera) {
        setCameraEnabled(false);
        setPermissionError(describeError("camera", err));
      }
    } finally {
      if (generation === generationRef.current.camera) setPending((p) => ({ ...p, camera: false }));
    }
  };

  const startMic = async (deviceId: string) => {
    const generation = ++generationRef.current.mic;
    setPending((p) => ({ ...p, mic: true }));
    try {
      // Same processing as in-room (browser NS on, AGC off, exact AEC).
      const audio = micCaptureProcessing(true, false);
      const capture = (id: string, exactAec: boolean) =>
        navigator.mediaDevices.getUserMedia({
          video: false,
          audio: {
            ...(id ? { deviceId: { exact: id } } : {}),
            ...audio,
            echoCancellation: exactAec ? { exact: true } : true,
          },
        });
      let stream: MediaStream;
      try {
        stream = await capture(deviceId, true);
      } catch (err: any) {
        // Exact AEC unsupported on this device: retry with AEC as a
        // strong preference instead of failing the mic test outright
        // (the in-room path already falls back this way).
        if (err?.name !== "OverconstrainedError") throw err;
        try {
          stream = await capture(deviceId, false);
        } catch (retryErr: any) {
          if (!deviceId || (retryErr?.name !== "OverconstrainedError" && retryErr?.name !== "NotFoundError")) {
            throw retryErr;
          }
          stream = await capture("", false);
          setSelectedMic("");
          persistPrefs({ micId: undefined });
        }
      }
      if (generation !== generationRef.current.mic) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      audioStreamRef.current?.getTracks().forEach((t) => t.stop());
      audioStreamRef.current = stream;
      setMicEnabled(true);
      setPermissionError(null);
      void refreshDevices();
      try {
        const ctx = new AudioContext();
        audioContextRef.current = ctx;
        await ctx.resume().catch(() => {});
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          if (generation !== generationRef.current.mic) return;
          analyser.getByteFrequencyData(data);
          const avg = data.reduce((a, b) => a + b, 0) / data.length;
          setMicLevel(Math.min(100, (avg / 128) * 100));
          animFrameRef.current = requestAnimationFrame(tick);
        };
        tick();
      } catch {}
    } catch (err: any) {
      if (generation === generationRef.current.mic) {
        setMicEnabled(false);
        setPermissionError(describeError("microphone", err));
      }
    } finally {
      if (generation === generationRef.current.mic) setPending((p) => ({ ...p, mic: false }));
    }
  };

  // Toggling one device never restarts the other.
  const handleToggleCamera = () => {
    if (pending.camera) return;
    if (cameraEnabled) stopCamera();
    else void startCamera(selectedCamera);
  };
  const handleToggleMic = () => {
    if (pending.mic) return;
    if (micEnabled) stopMic();
    else void startMic(selectedMic);
  };

  const handleCameraChange = (deviceId: string) => {
    setSelectedCamera(deviceId);
    persistPrefs({ cameraId: deviceId || undefined });
    if (cameraEnabled) void startCamera(deviceId);
  };
  const handleMicChange = (deviceId: string) => {
    setSelectedMic(deviceId);
    persistPrefs({ micId: deviceId || undefined });
    if (micEnabled) void startMic(deviceId);
  };
  const handleSpeakerChange = (deviceId: string) => {
    setSelectedSpeaker(deviceId);
    persistPrefs({ speakerId: deviceId || undefined });
  };

  const handleJoin = () => {
    if (joinedRef.current) return;
    joinedRef.current = true;
    persistPrefs({
      cameraId: selectedCamera || undefined,
      micId: selectedMic || undefined,
      speakerId: selectedSpeaker || undefined,
    });
    const cam = cameraEnabled;
    const mic = micEnabled;
    stopAll();
    onJoin(cam, mic);
  };

  const deviceSelect = (
    id: string,
    label: string,
    value: string,
    devices: MediaDeviceInfo[],
    fallbackLabel: string,
    onChange: (deviceId: string) => void,
  ) => (
      // Always render the picker (with "System default") even when the
      // browser enumerates no devices of this kind before permission —
      // consistent with the in-room device settings.
      <div>
        <label htmlFor={id} className="block text-xs text-gray-300 mb-1">{label}</label>
        <div className="relative">
          <select
            id={id}
            value={devices.some((d) => d.deviceId === value) ? value : ""}
            onChange={(e) => onChange(e.target.value)}
            className="w-full appearance-none px-3 py-2 rounded-xl bg-black border border-[#2a2a2a] text-xs text-white focus:outline-none focus:border-brand pr-8"
          >
            <option value="">System default</option>
            {devices.filter((d) => d.deviceId).map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `${fallbackLabel} ${i + 1}`}
              </option>
            ))}
          </select>
          <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-300 pointer-events-none" />
        </div>
      </div>
    );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center safe-area-dialog bg-black/90 backdrop-blur-sm" {...modal.backdropProps}>
      <div
        ref={modal.dialogRef}
        {...modal.dialogProps}
        aria-label={`Join ${roomTitle}`}
        className="w-full max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto scrollable-panel bg-[#111111] border border-[#2a2a2a] rounded-2xl shadow-2xl"
      >
        <div className="p-4 border-b border-[#2a2a2a]">
          <p className="text-xs text-gray-300">Joining</p>
          <h2 className="text-lg font-bold text-white break-words">{roomTitle}</h2>
          <p className="mt-1 text-xs text-gray-300">
            Camera and microphone start off. Turn on only what you want to share — your browser will ask permission then.
          </p>
        </div>

        <div className="relative bg-black aspect-video flex items-center justify-center">
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            aria-label="Camera preview"
            className={`w-full h-full object-cover -scale-x-100 ${cameraEnabled ? "" : "hidden"}`}
          />
          {!cameraEnabled && (
            <div className="flex flex-col items-center gap-2.5">
              <AvatarPortrait avatarId={getSavedAvatarId() || DEFAULT_AVATAR_ID} size={64} className="border border-white/10 shadow-lg" />
              <span className="text-xs text-gray-300">{pending.camera ? "Starting camera…" : "Camera off"}</span>
            </div>
          )}
          <div className="absolute bottom-3 left-3 px-2.5 py-1.5 rounded-lg bg-black/80 backdrop-blur-sm text-white text-sm font-semibold flex items-center gap-2 border border-white/10 max-w-[calc(100%-1.5rem)]">
            <AvatarPortrait avatarId={getSavedAvatarId() || DEFAULT_AVATAR_ID} size={20} />
            <span className="truncate" title={displayName}>{displayName}</span>
          </div>
        </div>

        {permissionError && (
          <div role="alert" className="mx-4 mt-3 p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-200 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>{permissionError}</span>
          </div>
        )}

        <div className="p-4 space-y-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              data-autofocus
              aria-pressed={cameraEnabled}
              aria-label={cameraEnabled ? "Turn camera off" : "Turn camera on"}
              disabled={pending.camera}
              onClick={handleToggleCamera}
              className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-semibold transition-colors min-h-[44px] disabled:opacity-60 ${
                cameraEnabled
                  ? "bg-brand/20 border border-brand text-brand"
                  : "bg-[#1a1a1a] border border-[#2a2a2a] text-gray-200"
              }`}
            >
              {pending.camera ? <Loader2 className="w-4 h-4 animate-spin" /> : cameraEnabled ? <Camera className="w-4 h-4" /> : <CameraOff className="w-4 h-4" />}
              {cameraEnabled ? "Camera On" : "Camera Off"}
            </button>
            <button
              type="button"
              aria-pressed={micEnabled}
              aria-label={micEnabled ? "Turn microphone off" : "Turn microphone on"}
              disabled={pending.mic}
              onClick={handleToggleMic}
              className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-semibold transition-colors min-h-[44px] disabled:opacity-60 ${
                micEnabled
                  ? "bg-brand/20 border border-brand text-brand"
                  : "bg-[#1a1a1a] border border-[#2a2a2a] text-gray-200"
              }`}
            >
              {pending.mic ? <Loader2 className="w-4 h-4 animate-spin" /> : micEnabled ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
              {micEnabled ? "Mic On" : "Mic Off"}
            </button>
          </div>

          {micEnabled && (
            <div className="flex items-center gap-2">
              <Mic className="w-3.5 h-3.5 text-gray-300 flex-shrink-0" />
              <div className="flex-1 h-1.5 bg-[#2a2a2a] rounded-full overflow-hidden" role="meter" aria-label="Microphone level" aria-valuenow={Math.round(micLevel)} aria-valuemin={0} aria-valuemax={100}>
                <div className="h-full bg-brand rounded-full transition-all duration-75" style={{ width: `${micLevel}%` }} />
              </div>
            </div>
          )}

          {deviceSelect("prejoin-camera", "Camera", selectedCamera, cameras, "Camera", handleCameraChange)}
          {deviceSelect("prejoin-mic", "Microphone", selectedMic, mics, "Microphone", handleMicChange)}
          {deviceSelect("prejoin-speaker", "Speaker (applies in the room)", selectedSpeaker, speakers, "Speaker", handleSpeakerChange)}

          <div className="flex gap-3 pt-1">
            {onCancel && (
              <button
                type="button"
                onClick={handleCancel}
                className="px-4 py-3 rounded-xl bg-[#1a1a1a] text-gray-200 text-sm hover:bg-[#2a2a2a] transition-colors min-h-[44px]"
              >
                Cancel
              </button>
            )}
            <button
              type="button"
              onClick={handleJoin}
              className="flex-1 py-3 rounded-xl bg-brand hover:bg-cyan-300 text-black font-bold text-sm shadow-lg shadow-brand/25 transition-all min-h-[44px]"
            >
              Join Room
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
