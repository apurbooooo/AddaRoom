import { describe, expect, it } from "vitest";
import {
  buildFfmpegMovieCommand,
  escapeSubtitleFilename,
  isMovieParticipant,
  isValidStartAt,
  shellQuote,
} from "@/lib/movie-stream";

const base = { rtmpUrl: "rtmps://ingress.example.test/x", streamKey: "secret-key" };

describe("ffmpeg movie command", () => {
  it("builds the basic realtime H.264/AAC RTMP command", () => {
    const command = buildFfmpegMovieCommand(base);
    expect(command).toContain("ffmpeg -re");
    expect(command).toContain("-i 'movie.mkv'");
    expect(command).toContain("-map 0:v:0");
    expect(command).toContain("-map 0:a:0?");
    // Single-quote shell quoting escapes the filter's own quotes.
    expect(command).toContain("scale='\\''min(1920,iw)'\\'':'\\''min(1080,ih)'\\''");
    expect(command).toContain("force_original_aspect_ratio=decrease");
    expect(command).toContain("-c:v libx264");
    expect(command).toContain("-preset veryfast");
    expect(command).toContain("-pix_fmt yuv420p");
    expect(command).toContain("-force_key_frames");
    expect(command).toContain("-c:a aac");
    expect(command).toContain("-b:a 160k");
    expect(command).toContain("-ac 2");
    expect(command.endsWith("-f flv 'rtmps://ingress.example.test/x/secret-key'")).toBe(true);
  });

  it("does not double the slash when the RTMP URL ends with one", () => {
    const command = buildFfmpegMovieCommand({ ...base, rtmpUrl: "rtmps://ingress.example.test/x/" });
    expect(command).toContain("'rtmps://ingress.example.test/x/secret-key'");
    expect(command).not.toContain("x//secret-key");
  });

  it("puts -ss before -i for a start timestamp and rejects junk", () => {
    const command = buildFfmpegMovieCommand({ ...base, startAt: "00:12:34" });
    expect(command.indexOf("-ss 00:12:34")).toBeGreaterThan(-1);
    expect(command.indexOf("-ss 00:12:34")).toBeLessThan(command.indexOf("-i "));
    expect(buildFfmpegMovieCommand({ ...base, startAt: "12:99" })).not.toContain("-ss");
    expect(buildFfmpegMovieCommand({ ...base, startAt: "; rm -rf /" })).not.toContain("-ss");
    expect(isValidStartAt("754")).toBe(true);
    expect(isValidStartAt("1:02:03")).toBe(true);
    expect(isValidStartAt("soon")).toBe(false);
  });

  it("selects the requested audio track", () => {
    expect(buildFfmpegMovieCommand({ ...base, audioTrackIndex: 2 })).toContain("-map 0:a:2?");
  });

  it("burns in subtitles with ffmpeg-level escaping", () => {
    expect(escapeSubtitleFilename("a:b'c")).toBe("a\\:b'\\\\\\''c");
    // Commas/semicolons/brackets split the filterchain if unescaped.
    expect(escapeSubtitleFilename("a,b;c[d].mkv")).toBe("a\\,b\\;c\\[d\\].mkv");
    // Windows paths: backslashes doubled, drive colon escaped.
    expect(escapeSubtitleFilename("C:\\Movies\\film, part 1.mkv")).toBe(
      "C\\:\\\\Movies\\\\film\\, part 1.mkv",
    );
    const command = buildFfmpegMovieCommand({
      ...base,
      filename: "/movies/it's a film, part 1.mkv",
      burnSubtitles: true,
      subtitleIndex: 1,
    });
    expect(command).toContain("film\\, part 1.mkv");
    expect(command).toContain(":si=1");
  });

  it("shell-quotes filenames with spaces and quotes (posix)", () => {
    const command = buildFfmpegMovieCommand({ ...base, filename: 'my "movie" $HOME `x`.mkv' });
    // Inside single quotes $ and backtick are literal in bash/zsh.
    expect(command).toContain("-i 'my \"movie\" $HOME `x`.mkv'");
    expect(shellQuote("plain.mkv")).toBe("'plain.mkv'");
    expect(shellQuote("it's.mkv")).toBe("'it'\\''s.mkv'");
  });

  it("quotes for PowerShell without backslash escapes", () => {
    // PowerShell: single quotes are literal except '' for a quote;
    // $ and backtick must NOT be backslash-escaped (backslash is
    // literal there and $ would still expand in double quotes).
    expect(shellQuote("C:\\My $movie `x`.mkv", "powershell")).toBe("'C:\\My $movie `x`.mkv'");
    expect(shellQuote("it's.mkv", "powershell")).toBe("'it''s.mkv'");
    const command = buildFfmpegMovieCommand({
      ...base,
      filename: "C:\\Movies\\it's $here.mkv",
      shell: "powershell",
      burnSubtitles: true,
    });
    expect(command).toContain("-i 'C:\\Movies\\it''s $here.mkv'");
    expect(command).not.toContain("\\$");
    expect(command).not.toContain('\"');
  });
});

describe("movie participant detection", () => {
  it("matches by identity and by metadata flag", () => {
    expect(isMovieParticipant({ identity: "addaroom-movie" })).toBe(true);
    expect(isMovieParticipant({ identity: "p1", metadata: '{"isMovieStream":true}' })).toBe(true);
    expect(isMovieParticipant({ identity: "p1", metadata: '{"isHost":true}' })).toBe(false);
    expect(isMovieParticipant({ identity: "p1", metadata: "not json" })).toBe(false);
    expect(isMovieParticipant({ identity: "p1" })).toBe(false);
  });
});
