import { describe, expect, it, vi } from "vitest";
import { capturePlaybackAudio, isMonitoredSpeaker, isPlaybackAudioInput } from "../share-audio-input";

const monitor = {
  kind: "audioinput",
  label: "Monitor of AddaRoom Playback",
  deviceId: "pipewire-monitor",
} as MediaDeviceInfo;

describe("screen share playback input", () => {
  it("recognizes playback devices and rejects physical microphones", async () => {
    const mic = { ...monitor, label: "Built-in Microphone" };
    const capture = vi.fn();
    expect(isPlaybackAudioInput(monitor)).toBe(true);
    expect(isPlaybackAudioInput({ ...monitor, label: "Stereo Mix" })).toBe(true);
    expect(isPlaybackAudioInput({ ...monitor, label: "Mixage stéréo (Realtek Audio)" })).toBe(true);
    expect(isPlaybackAudioInput({ ...monitor, label: "VoiceMeeter Output (VB-Audio VoiceMeeter VAIO)" })).toBe(true);
    expect(isPlaybackAudioInput({ ...monitor, label: "PipeWire_Virtual_Loopback" })).toBe(true);
    expect(isPlaybackAudioInput({ ...monitor, deviceId: "" })).toBe(false);
    await expect(capturePlaybackAudio(mic, capture)).rejects.toThrow("playback monitor");
    expect(capture).not.toHaveBeenCalled();
  });

  it("identifies the monitor's own speaker for echo prevention", () => {
    expect(isMonitoredSpeaker(monitor.label, "AddaRoom Playback")).toBe(true);
    expect(isMonitoredSpeaker(monitor.label, "Built-in Audio Analog Stereo")).toBe(false);
  });

  it("captures only the chosen playback input with voice processing off", async () => {
    const sound = {} as MediaStreamTrack;
    const extra = { stop: vi.fn() };
    const capture = vi.fn(async () => ({
      getAudioTracks: () => [sound],
      getTracks: () => [sound, extra],
    }) as unknown as MediaStream);
    await expect(capturePlaybackAudio(monitor, capture)).resolves.toBe(sound);
    expect(capture).toHaveBeenCalledWith({
      video: false,
      audio: {
        deviceId: { exact: monitor.deviceId },
        echoCancellation: { exact: false },
        noiseSuppression: { exact: false },
        autoGainControl: { exact: false },
        channelCount: { ideal: 2 },
        sampleRate: { ideal: 48000 },
      },
    });
    expect(extra.stop).toHaveBeenCalledOnce();
  });
});
