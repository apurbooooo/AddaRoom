"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Clapperboard, Copy, Check, Loader2, Square, X, AlertCircle, ShieldAlert } from "lucide-react";
import { useModalDialog } from "@/components/ui/use-modal-dialog";
import { buildFfmpegMovieCommand, isValidStartAt, type FfmpegShell, type MovieStreamStatus } from "@/lib/movie-stream";
import { fetchWithTimeout, MUTATION_TIMEOUT_MS, POLL_TIMEOUT_MS } from "@/lib/fetch-with-timeout";

interface MovieStreamDialogProps {
  isOpen: boolean;
  onClose: () => void;
  roomCode: string;
  participantId: string;
  sessionSecret: string;
  /** True while the 🎬 Movie participant is actually in the room. */
  isMovieInRoom: boolean;
  onNotify?: (message: string) => void;
}

type Phase = "idle" | "creating" | "ready" | "stopping";

/**
 * Host dialog for streaming a local movie file (MKV/HEVC) into the room via
 * ffmpeg -> LiveKit RTMP ingress. The stream key lives only in this
 * component's state and inside the copyable command; closing the dialog
 * keeps the state (the parent keeps it mounted), so reopening does not
 * rotate the key mid-movie.
 */
export function MovieStreamDialog({
  isOpen,
  onClose,
  roomCode,
  participantId,
  sessionSecret,
  isMovieInRoom,
  onNotify,
}: MovieStreamDialogProps) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [rtmpUrl, setRtmpUrl] = useState<string | null>(null);
  const [streamKey, setStreamKey] = useState<string | null>(null);
  const [status, setStatus] = useState<MovieStreamStatus>("none");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [filename, setFilename] = useState("movie.mkv");
  const [burnSubtitles, setBurnSubtitles] = useState(false);
  const [subtitleIndex, setSubtitleIndex] = useState(0);
  const [startAt, setStartAt] = useState("");
  const [audioTrackIndex, setAudioTrackIndex] = useState(0);
  // Quoting differs per shell; default to PowerShell on Windows.
  const [shell, setShell] = useState<FfmpegShell>(() =>
    typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent) ? "powershell" : "posix",
  );
  const modal = useModalDialog(isOpen, onClose);
  const busyRef = useRef(false);

  const callApi = useCallback(
    async (action: "create" | "stop" | "status") => {
      const res = await fetchWithTimeout(
        `/api/rooms/${encodeURIComponent(roomCode)}/movie-stream`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ participantId, sessionSecret, action }),
        },
        action === "status" ? POLL_TIMEOUT_MS : MUTATION_TIMEOUT_MS,
      );
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          typeof data.message === "string" ? data.message : "Something went wrong. Please try again.",
        );
      }
      return data;
    },
    [roomCode, participantId, sessionSecret],
  );

  const handleCreate = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setPhase("creating");
    setError(null);
    try {
      const data = await callApi("create");
      setRtmpUrl(typeof data.rtmpUrl === "string" ? data.rtmpUrl : null);
      setStreamKey(typeof data.streamKey === "string" ? data.streamKey : null);
      setStatus("waiting");
      setPhase("ready");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not set up the movie stream.");
      setPhase(streamKey ? "ready" : "idle");
    } finally {
      busyRef.current = false;
    }
  };

  const handleStop = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setPhase("stopping");
    setError(null);
    try {
      await callApi("stop");
      setRtmpUrl(null);
      setStreamKey(null);
      setStatus("none");
      setPhase("idle");
      onNotify?.("Movie stream stopped. The stream key no longer works.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not stop the movie stream.");
      setPhase("ready");
    } finally {
      busyRef.current = false;
    }
  };

  // Poll ingress status while a key exists and the dialog is open.
  useEffect(() => {
    if (!isOpen || phase !== "ready") return;
    let cancelled = false;
    const poll = async () => {
      try {
        const data = await callApi("status");
        if (!cancelled && typeof data.status === "string") {
          setStatus(data.status as MovieStreamStatus);
        }
      } catch {
        // Transient poll failures are fine; the tile appearing is the proof.
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isOpen, phase, callApi]);

  if (!isOpen) return null;

  const startAtInvalid = startAt.trim() !== "" && !isValidStartAt(startAt);
  const command =
    rtmpUrl && streamKey
      ? buildFfmpegMovieCommand({
          rtmpUrl,
          streamKey,
          filename,
          burnSubtitles,
          subtitleIndex,
          startAt: startAtInvalid ? "" : startAt,
          audioTrackIndex,
          shell,
        })
      : null;

  const effectiveStatus: MovieStreamStatus = isMovieInRoom ? "streaming" : status;
  const statusText =
    effectiveStatus === "streaming"
      ? "Streaming — everyone can see the movie now."
      : effectiveStatus === "error"
        ? "The stream hit an error. Check the ffmpeg window, then create a fresh command if needed."
        : effectiveStatus === "complete"
          ? "The stream ended (ffmpeg finished or stopped)."
          : "Waiting for ffmpeg to connect — the 🎬 Movie tile appears when it does.";

  const handleCopy = async () => {
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Copy failed — select the command text and copy it manually.");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-150 max-sm:items-end max-sm:p-0 safe-area-dialog-top"
      {...modal.backdropProps}
    >
      <div
        ref={modal.dialogRef}
        {...modal.dialogProps}
        aria-label="Stream a movie file"
        className="relative w-full max-w-xl rounded-2xl bg-[#111111] border border-[#2a2a2a] p-6 shadow-2xl text-white max-h-[90dvh] overflow-y-auto scrollable-panel max-sm:max-w-none max-sm:rounded-t-3xl max-sm:rounded-b-none max-sm:border-b-0 max-sm:px-4 max-sm:pb-[calc(1.5rem+env(safe-area-inset-bottom))]"
      >
        <button
          onClick={onClose}
          className="absolute top-3 right-3 min-w-11 min-h-11 grid place-items-center text-gray-400 hover:text-white rounded-lg hover:bg-[#1a1a1a] transition-colors"
          aria-label="Close movie stream dialog"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2 mb-4">
          <div className="p-2.5 rounded-xl bg-brand/10 text-brand border border-brand/20">
            <Clapperboard className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-white">Stream a movie file (MKV/HEVC)</h3>
            <p className="text-xs text-gray-300">
              Your computer decodes the file with ffmpeg — friends just watch, phone included.
            </p>
          </div>
        </div>

        <ol className="mb-4 space-y-1.5 text-xs text-gray-300 list-decimal list-inside">
          <li>Install ffmpeg once (ffmpeg.org), then create the stream command below.</li>
          <li>
            Replace <span className="font-mono text-gray-100">movie.mkv</span> with your file&apos;s
            path and run the command in a terminal. Keep that window open while watching.
          </li>
          <li>The 🎬 Movie tile appears on stage for everyone, in sync, with sound.</li>
        </ol>

        {error && (
          <div role="alert" className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {phase === "idle" || phase === "creating" ? (
          <button
            onClick={() => void handleCreate()}
            disabled={phase === "creating"}
            data-autofocus
            className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-brand hover:bg-cyan-300 text-black font-bold text-sm shadow-lg shadow-brand/25 transition-all min-h-[44px] disabled:opacity-60 disabled:cursor-wait"
          >
            {phase === "creating" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Clapperboard className="w-4 h-4" />}
            {phase === "creating" ? "Creating stream…" : "Create stream command"}
          </button>
        ) : (
          <>
            <p className="mb-3 rounded-xl border border-brand/30 bg-brand/10 px-3 py-2 text-xs text-brand" role="status" aria-live="polite">
              {statusText}
            </p>

            <div className="grid grid-cols-2 gap-3 mb-3 text-xs">
              <label className="col-span-2 block text-gray-300">
                Movie file path
                <input
                  value={filename}
                  onChange={(event) => setFilename(event.target.value)}
                  placeholder="movie.mkv"
                  autoComplete="off"
                  className="mt-1 w-full rounded-lg border border-[#333] bg-black px-2.5 py-2 font-mono text-xs text-white outline-none focus:border-brand"
                />
              </label>
              <label className="block text-gray-300">
                Start at (optional)
                <input
                  value={startAt}
                  onChange={(event) => setStartAt(event.target.value)}
                  placeholder="00:12:34"
                  autoComplete="off"
                  aria-invalid={startAtInvalid || undefined}
                  className="mt-1 w-full rounded-lg border border-[#333] bg-black px-2.5 py-2 font-mono text-xs text-white outline-none focus:border-brand"
                />
                {startAtInvalid && <span className="mt-1 block text-rose-300">Use HH:MM:SS, e.g. 00:12:34.</span>}
              </label>
              <label className="block text-gray-300">
                Audio track
                <select
                  value={audioTrackIndex}
                  onChange={(event) => setAudioTrackIndex(Number(event.target.value))}
                  className="mt-1 w-full rounded-lg border border-[#333] bg-black px-2.5 py-2 text-xs text-white outline-none focus:border-brand"
                >
                  <option value={0}>First audio track</option>
                  <option value={1}>Second audio track</option>
                  <option value={2}>Third audio track</option>
                  <option value={3}>Fourth audio track</option>
                </select>
              </label>
              <label className="block text-gray-300">
                Terminal
                <select
                  value={shell}
                  onChange={(event) => setShell(event.target.value as FfmpegShell)}
                  className="mt-1 w-full rounded-lg border border-[#333] bg-black px-2.5 py-2 text-xs text-white outline-none focus:border-brand"
                >
                  <option value="powershell">Windows PowerShell</option>
                  <option value="posix">macOS / Linux terminal</option>
                </select>
              </label>
              <label className="flex items-center gap-2 text-gray-300">
                <input
                  type="checkbox"
                  checked={burnSubtitles}
                  onChange={(event) => setBurnSubtitles(event.target.checked)}
                  className="accent-brand"
                />
                Burn in subtitles
              </label>
              {burnSubtitles && (
                <label className="block text-gray-300">
                  Subtitle track
                  <select
                    value={subtitleIndex}
                    onChange={(event) => setSubtitleIndex(Number(event.target.value))}
                    className="mt-1 w-full rounded-lg border border-[#333] bg-black px-2.5 py-2 text-xs text-white outline-none focus:border-brand"
                  >
                    <option value={0}>First subtitle track</option>
                    <option value={1}>Second subtitle track</option>
                    <option value={2}>Third subtitle track</option>
                    <option value={3}>Fourth subtitle track</option>
                  </select>
                </label>
              )}
            </div>

            {command && (
              <>
                <label htmlFor="movie-ffmpeg-command" className="block text-xs font-semibold text-gray-300 mb-1.5">
                  Run this in your terminal
                </label>
                <textarea
                  id="movie-ffmpeg-command"
                  readOnly
                  value={command}
                  rows={5}
                  onFocus={(event) => event.target.select()}
                  className="w-full rounded-xl border border-[#2a2a2a] bg-black px-3 py-2.5 font-mono text-[11px] leading-relaxed text-gray-100 outline-none focus:border-brand"
                />
                <p className="mt-2 flex items-start gap-1.5 text-[11px] text-amber-200">
                  <ShieldAlert className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
                  <span>
                    Don&apos;t share this command — it contains your private stream key. Anyone with
                    it could stream into this room until you stop the stream.
                  </span>
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    onClick={() => void handleCopy()}
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-brand hover:bg-cyan-300 text-black text-xs font-bold min-h-[44px] transition-colors"
                  >
                    {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                    {copied ? "Copied" : "Copy command"}
                  </button>
                  <button
                    onClick={() => void handleStop()}
                    disabled={phase === "stopping"}
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 border border-rose-600/40 text-rose-300 text-xs font-semibold min-h-[44px] disabled:opacity-50 transition-colors"
                  >
                    {phase === "stopping" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Square className="w-4 h-4" />}
                    Stop stream
                  </button>
                </div>
              </>
            )}
          </>
        )}

        <div className="mt-4 space-y-1.5 text-[11px] leading-relaxed text-gray-400">
          <p>
            Pause/seek: stop ffmpeg (Ctrl+C), set “Start at”, and run the command again — the same
            key keeps working until you press Stop stream.
          </p>
          <p>
            Subtitles: burning in uses the file&apos;s own subtitle track. If your file path has
            spaces or special characters and ffmpeg complains, rename the file to something simple
            like <span className="font-mono">movie.mkv</span> first.
          </p>
          <p>
            Easier on your CPU: replace <span className="font-mono">libx264</span> with your GPU
            encoder — <span className="font-mono">h264_nvenc</span> (NVIDIA),{" "}
            <span className="font-mono">h264_videotoolbox</span> (Mac), or{" "}
            <span className="font-mono">h264_qsv</span> (Intel) — and drop{" "}
            <span className="font-mono">-preset veryfast</span>.
          </p>
          <p>Windows: pick “Windows PowerShell” above so the command is quoted for PowerShell, and use your full file path.</p>
        </div>
      </div>
    </div>
  );
}
