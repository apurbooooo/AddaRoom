import { Track } from "livekit-client";

export type CameraRenderState = "off" | "initializing" | "ready" | "muted";

export function getCameraRenderState(publication: { track?: unknown; isMuted?: boolean } | undefined): CameraRenderState {
  if (!publication) return "off";
  if (publication.isMuted) return "muted";
  if (publication.track) return "ready";
  return "initializing";
}

export function isRenderableCameraTrack(track: { source?: Track.Source; kind?: Track.Kind } | undefined): boolean {
  return track?.source === Track.Source.Camera && track?.kind === Track.Kind.Video;
}

export function getCameraTransform(options: { isLocal: boolean; mirrorLocalPreview?: boolean; source?: Track.Source }): string {
  // Mirror only the local camera preview (the familiar selfie view). Remote
  // cameras and screen shares are never mirrored, so shared text stays
  // readable. The transform applies to the <video> element only, not to
  // labels/controls overlaid on the tile.
  if (options.isLocal && options.source === Track.Source.Camera && options.mirrorLocalPreview !== false) {
    return "scaleX(-1)";
  }
  return "none";
}
