/**
 * Shared constants + ffmpeg command generation for the "stream a movie file"
 * feature. The host's computer runs ffmpeg, which decodes the local file
 * (MKV/HEVC included — the browser never has to) and pushes RTMP into a
 * LiveKit ingress. The ingress joins the room as a pseudo-participant whose
 * tracks use the screen-share sources, so the existing stage renders it.
 */

/** LiveKit identity of the ingress pseudo-participant (one per room). */
export const MOVIE_PARTICIPANT_IDENTITY = "addaroom-movie";
export const MOVIE_PARTICIPANT_NAME = "🎬 Movie";

export function isMovieParticipantIdentity(identity: string | undefined | null): boolean {
  return identity === MOVIE_PARTICIPANT_IDENTITY;
}

/** True for the ingress participant, by identity or by its metadata flag. */
export function isMovieParticipant(participant: {
  identity: string;
  metadata?: string;
}): boolean {
  if (isMovieParticipantIdentity(participant.identity)) return true;
  try {
    const parsed = JSON.parse(participant.metadata || "{}") as Record<string, unknown>;
    return parsed.isMovieStream === true;
  } catch {
    return false;
  }
}

export type MovieStreamStatus = "none" | "waiting" | "streaming" | "error" | "complete";

export interface FfmpegCommandOptions {
  /** RTMP ingest URL from LiveKit (without the stream key). */
  rtmpUrl: string;
  /** Secret stream key. Only ever shown to the host inside the command. */
  streamKey: string;
  /** Local file path/name; placeholder the host replaces. */
  filename?: string;
  /** Burn the file's first subtitle stream into the picture. */
  burnSubtitles?: boolean;
  /** Subtitle stream index inside the file (default 0). */
  subtitleIndex?: number;
  /** Start position, e.g. "00:12:34" or "754". Empty = from the beginning. */
  startAt?: string;
  /** Audio stream index inside the file (default 0 = first audio track). */
  audioTrackIndex?: number;
}

/** Quote a value for bash/zsh (and PowerShell, for simple paths). */
export function shellQuote(value: string): string {
  return `"${value.replace(/(["$`\\])/g, "\\$1")}"`;
}

/**
 * Escape a filename for use inside ffmpeg's subtitles filter. The filter
 * parser treats `:` `'` `[` `]` `;` `,` specially; the whole -vf argument
 * is already shell-quoted, so this is purely ffmpeg-level escaping.
 */
export function escapeSubtitleFilename(filename: string): string {
  return filename.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

const START_AT_PATTERN = /^(\d{1,2}:)?[0-5]?\d:[0-5]\d(\.\d+)?$|^\d+(\.\d+)?$/;

export function isValidStartAt(value: string): boolean {
  return START_AT_PATTERN.test(value.trim());
}

/**
 * Build the copy-paste ffmpeg command. Decodes whatever the file is
 * (HEVC/MKV fine), scales to at most 1080p without upscaling, encodes
 * H.264 + stereo AAC, and pushes RTMP in realtime (-re).
 */
export function buildFfmpegMovieCommand(options: FfmpegCommandOptions): string {
  const filename = options.filename?.trim() || "movie.mkv";
  const audioIndex = Math.max(0, Math.floor(options.audioTrackIndex ?? 0));
  const subtitleIndex = Math.max(0, Math.floor(options.subtitleIndex ?? 0));
  const startAt = options.startAt?.trim();

  const filters = [
    // Cap at 1080p, keep aspect, never upscale, even dimensions for yuv420p.
    "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    "fps=30",
  ];
  if (options.burnSubtitles) {
    filters.push(`subtitles='${escapeSubtitleFilename(filename)}':si=${subtitleIndex}`);
  }

  const target = `${options.rtmpUrl.replace(/\/+$/, "")}/${options.streamKey}`;

  const parts = [
    "ffmpeg",
    "-re",
    ...(startAt && isValidStartAt(startAt) ? ["-ss", startAt] : []),
    "-i", shellQuote(filename),
    "-map", "0:v:0",
    "-map", `0:a:${audioIndex}?`,
    "-vf", shellQuote(filters.join(",")),
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-profile:v", "high",
    "-pix_fmt", "yuv420p",
    "-b:v", "7000k",
    "-maxrate", "7000k",
    "-bufsize", "14000k",
    // A keyframe every 2 seconds keeps joining/seeking viewers in sync.
    "-force_key_frames", shellQuote("expr:gte(t,n_forced*2)"),
    "-c:a", "aac",
    "-b:a", "160k",
    "-ac", "2",
    "-ar", "48000",
    "-f", "flv",
    shellQuote(target),
  ];
  return parts.join(" ");
}
