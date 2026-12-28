export function isPlaybackAudioInput(device: MediaDeviceInfo): boolean {
  const label = device.label.trim().replaceAll("_", " ");
  return device.kind === "audioinput" &&
    !!device.deviceId &&
    /^(?:monitor (?:of|source of)\b)|\b(?:stereo mix|mixage stéréo|stereomix|what (?:u|you) hear|blackhole|cable output|voicemeeter (?:aux )?output|loopback)\b/i.test(label);
}

export function isMonitoredSpeaker(inputLabel: string, speakerLabel: string): boolean {
  const monitor = inputLabel.match(/^monitor (?:of|source of)\s+(.+)$/i);
  return !!monitor && monitor[1].trim().toLowerCase() === speakerLabel.trim().toLowerCase();
}

export async function capturePlaybackAudio(
  device: MediaDeviceInfo,
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream> =
    (constraints) => navigator.mediaDevices.getUserMedia(constraints),
): Promise<MediaStreamTrack> {
  if (!isPlaybackAudioInput(device)) throw new Error("Choose a playback monitor or virtual audio input.");

  const stream = await getUserMedia({
    video: false,
    audio: {
      deviceId: { exact: device.deviceId },
      echoCancellation: { exact: false },
      noiseSuppression: { exact: false },
      autoGainControl: { exact: false },
      channelCount: { ideal: 2 },
      sampleRate: { ideal: 48000 },
    },
  });
  const track = stream.getAudioTracks()[0];
  for (const captured of stream.getTracks()) {
    if (captured !== track) captured.stop();
  }
  if (!track) throw new Error("The selected playback input returned no audio.");
  return track;
}
