import { describe, expect, it } from "vitest";
import { extractYouTubeVideoId, validateDirectMediaUrl } from "@/lib/media-source-validation";

describe("media source validation", () => {
  it("extracts standard YouTube watch URLs", () => {
    expect(extractYouTubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
  });
  it("extracts shorts and youtu.be URLs", () => {
    expect(extractYouTubeVideoId("https://youtu.be/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://youtube.com/shorts/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
  });
  it("rejects malformed YouTube identifiers", () => {
    expect(extractYouTubeVideoId("https://youtube.com/watch?v=bad")).toBeNull();
  });
  it("accepts supported direct media URL extensions", () => {
    expect(validateDirectMediaUrl("https://cdn.example.test/video.mp4")).toEqual({ ok: true, url: "https://cdn.example.test/video.mp4" });
    expect(validateDirectMediaUrl("https://cdn.example.test/video.webm").ok).toBe(true);
  });
  it("accepts extensionless URLs because the response MIME type is authoritative", () => {
    expect(validateDirectMediaUrl("https://cdn.example.test/media").ok).toBe(true);
  });
  it("rejects unsupported protocols", () => {
    expect(validateDirectMediaUrl("file:///tmp/video.mp4").ok).toBe(false);
  });
  it("rejects malformed URLs", () => {
    expect(validateDirectMediaUrl("not a url").ok).toBe(false);
  });
  it("rejects obvious unsupported extensions with an honest explanation", () => {
    const result = validateDirectMediaUrl("https://example.test/page.html");
    expect(result.ok).toBe(false);
  });
});

import { detectMediaSource, parseSoundCloudUrl, parseSpotifyUrl } from "@/lib/media-source-validation";

describe("media source detection (queue add path)", () => {
  it("accepts every YouTube link form, including the nocookie embed the dialog used to send", () => {
    for (const url of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtube.com/watch?v=dQw4w9WgXcQ&list=PL123",
      "https://youtu.be/dQw4w9WgXcQ?t=42",
      "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://www.youtube.com/live/dQw4w9WgXcQ",
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1",
      "dQw4w9WgXcQ",
    ]) {
      expect(detectMediaSource(url), url).toEqual({
        sourceType: "youtube",
        canonicalUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      });
    }
  });

  it("accepts Spotify track/album/playlist/episode links and canonicalizes them", () => {
    const id = "4uLU6hMCjMI75M1A2tKUQC";
    for (const kind of ["track", "album", "playlist", "episode", "show", "artist"]) {
      expect(parseSpotifyUrl(`https://open.spotify.com/${kind}/${id}?si=abc`)?.canonicalUrl).toBe(
        `https://open.spotify.com/${kind}/${id}`,
      );
    }
    expect(detectMediaSource(`https://open.spotify.com/intl-de/track/${id}`)).toEqual({
      sourceType: "spotify",
      canonicalUrl: `https://open.spotify.com/track/${id}`,
    });
    expect(parseSpotifyUrl(`https://open.spotify.com/track/${id}`)?.embedUrl).toContain(
      `https://open.spotify.com/embed/track/${id}`,
    );
  });

  it("accepts SoundCloud track and set links", () => {
    expect(detectMediaSource("https://soundcloud.com/artist-name/track-name")).toEqual({
      sourceType: "soundcloud",
      canonicalUrl: "https://soundcloud.com/artist-name/track-name",
    });
    expect(parseSoundCloudUrl("https://m.soundcloud.com/artist/sets/my-set")?.canonicalUrl).toBe(
      "https://soundcloud.com/artist/sets/my-set",
    );
    expect(parseSoundCloudUrl("https://soundcloud.com/artist/track")?.embedUrl).toContain(
      "https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Fartist%2Ftrack",
    );
  });

  it("still accepts direct https media files", () => {
    expect(detectMediaSource("https://cdn.example.com/movie.mp4")).toEqual({
      sourceType: "direct",
      canonicalUrl: "https://cdn.example.com/movie.mp4",
    });
  });

  it("rejects lookalike domains, private hosts, and non-https links with human reasons", () => {
    for (const url of [
      "https://fakeyoutube.com/watch?v=dQw4w9WgXcQ",
      "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
      "https://open.spotify.com.evil.example/track/4uLU6hMCjMI75M1A2tKUQC",
      "https://soundcloud.com.evil.example/artist/track",
      "https://192.168.1.10/movie.mp4",
      "https://127.0.0.1/movie.mp4",
      "https://[::1]/movie.mp4",
      "https://localhost/movie.mp4",
      "http://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "http://cdn.example.com/movie.mp4",
      "file:///tmp/movie.mp4",
      "javascript:alert(1)",
    ]) {
      const result = detectMediaSource(url);
      // Lookalike provider hosts fall through to direct validation, which
      // rejects page-like URLs; nothing here may be queued as playable.
      expect(result.sourceType, url).toBeNull();
      if (result.sourceType === null) expect(result.reason.length).toBeGreaterThan(10);
    }
  });

  it("rejects malformed provider links instead of queueing the page", () => {
    expect(detectMediaSource("https://www.youtube.com/watch?v=bad").sourceType).toBeNull();
    expect(detectMediaSource("https://open.spotify.com/track/short").sourceType).toBeNull();
    expect(detectMediaSource("https://soundcloud.com/discover").sourceType).toBeNull();
    expect(validateDirectMediaUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ").ok).toBe(false);
  });
});
