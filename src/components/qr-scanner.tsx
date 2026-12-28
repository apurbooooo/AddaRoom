"use client";

import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import { CameraOff, Check, Flashlight, FlashlightOff, QrCode, RefreshCw, X } from "lucide-react";
import { parseRoomCodeFromQr } from "@/lib/qr-scan";
import { soundManager } from "@/lib/sound-effects";
import { useModalDialog } from "@/components/ui/use-modal-dialog";

type ScannerState = "starting" | "scanning" | "found" | "error";

/** Viewfinder overlay. Memoized so hint/status re-renders never restart
 *  its animations; every animation is transform/opacity only (GPU
 *  compositor), with static glow shadows — no blur or layout motion. */
const Viewfinder = memo(function Viewfinder({ state }: { state: ScannerState }) {
  const found = state === "found";
  const corner = `absolute h-11 w-11 transition-colors duration-200 ${
    found
      ? "border-emerald-400 [filter:drop-shadow(0_0_7px_rgba(52,211,153,0.85))]"
      : "border-cyan-300 [filter:drop-shadow(0_0_7px_rgba(103,232,249,0.8))]"
  } ${state === "starting" ? "qr-corner-pulse" : ""}`;
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <div
        className="qr-frame-in relative aspect-square rounded-[28px] shadow-[0_0_0_9999px_rgba(0,0,0,0.58),0_0_44px_rgba(34,211,238,0.16)]"
        style={{ "--qr-size": "min(72vw,320px)", width: "var(--qr-size)" } as React.CSSProperties}
      >
        {/* faint inner guide ring */}
        <span className="absolute inset-0 rounded-[28px] border border-white/15" />
        <span className={`${corner} left-0 top-0 rounded-tl-[28px] border-l-4 border-t-4`} />
        <span className={`${corner} right-0 top-0 rounded-tr-[28px] border-r-4 border-t-4`} />
        <span className={`${corner} bottom-0 left-0 rounded-bl-[28px] border-b-4 border-l-4`} />
        <span className={`${corner} bottom-0 right-0 rounded-br-[28px] border-b-4 border-r-4`} />
        {state === "scanning" && (
          <span className="qr-scanline absolute left-3 right-3 top-0 h-14">
            <span className="absolute inset-0 bg-gradient-to-b from-transparent via-cyan-300/20 to-transparent" />
            <span className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-gradient-to-r from-transparent via-cyan-200 to-transparent shadow-[0_0_14px_rgba(103,232,249,0.95)]" />
          </span>
        )}
        {found && (
          <>
            <span className="qr-found-flash absolute inset-0 rounded-[28px] bg-emerald-400/25" />
            <span className="absolute inset-0 grid place-items-center">
              <span className="qr-found-ring absolute h-20 w-20 rounded-full border-2 border-emerald-300/80" />
              <span className="qr-check-pop grid h-[72px] w-[72px] place-items-center rounded-full bg-gradient-to-br from-emerald-300 to-emerald-500 text-black shadow-[0_0_36px_rgba(52,211,153,0.75)]">
                <Check className="h-9 w-9" strokeWidth={3.5} />
              </span>
            </span>
          </>
        )}
      </div>
    </div>
  );
});

export function QrScanner({ onClose, onCode }: { onClose: () => void; onCode: (code: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const foundRef = useRef(false);
  const lastInvalidAtRef = useRef(0);
  const [state, setState] = useState<ScannerState>("starting");
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState("Point your camera at the room QR code");
  const [foundCode, setFoundCode] = useState<string | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [hasMultipleCameras, setHasMultipleCameras] = useState(false);

  // The scanner opens above the join-code modal: registering as the
  // topmost dialog gives it initial focus, the Tab trap and Escape
  // (previously Escape closed the modal underneath instead).
  const modal = useModalDialog(true, onClose);
  const readerRef = useRef<{ reset: () => void } | null>(null);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;

  const stopCamera = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    try { readerRef.current?.reset(); } catch {}
    readerRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const handlePayload = useCallback(
    (payload: string) => {
      if (foundRef.current) return;
      const code = parseRoomCodeFromQr(payload);
      if (!code) {
        const now = Date.now();
        if (now - lastInvalidAtRef.current > 2500) {
          lastInvalidAtRef.current = now;
          setHint("That QR isn't an AddaRoom room — keep trying");
          window.setTimeout(() => {
            if (!foundRef.current) setHint("Point your camera at the room QR code");
          }, 2500);
        }
        return;
      }
      foundRef.current = true;
      // Beep + buzz in the same tick the success state renders, so the
      // sound, vibration and green check land together like a real
      // scanner. Audio was unlocked on the tap that opened the scanner.
      soundManager.playScanBeep();
      soundManager.vibrate(60);
      setFoundCode(code);
      setState("found");
      stopCamera();
      window.setTimeout(() => onCodeRef.current(code), 450);
    },
    [stopCamera],
  );

  // Fallback unlock (the opening tap already unlocked in the join
  // modal); harmless if the context is already running.
  useEffect(() => {
    soundManager.unlock();
  }, []);

  useEffect(() => {
    let cancelled = false;

    const start = async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setError("Camera scanning needs a secure (HTTPS) connection. You can type the code instead.");
        setState("error");
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play().catch(() => {});

        const track = stream.getVideoTracks()[0];
        const capabilities = (track?.getCapabilities?.() ?? {}) as { torch?: boolean };
        setTorchSupported(Boolean(capabilities.torch));
        setTorchOn(false);
        navigator.mediaDevices
          .enumerateDevices()
          .then((devices) => {
            if (!cancelled) setHasMultipleCameras(devices.filter((d) => d.kind === "videoinput").length > 1);
          })
          .catch(() => {});

        setState("scanning");

        // Let ZXing drive decoding from the video element itself (the
        // proven path used by scanner apps); our own canvas loop proved
        // unreliable on iOS.
        const { BrowserQRCodeReader } = await import("@zxing/library");
        if (cancelled) return;
        const reader = new BrowserQRCodeReader(60);
        readerRef.current = reader;
        await reader.decodeFromStream(stream, video, (result) => {
          if (result?.getText()) handlePayload(result.getText());
        });
      } catch (err) {
        if (cancelled) return;
        const name = err instanceof DOMException ? err.name : "";
        setError(
          name === "NotAllowedError"
            ? "Camera permission was denied. Allow camera access, or type the code instead."
            : name === "NotFoundError" || name === "OverconstrainedError"
              ? "No camera was found on this device. You can type the code instead."
              : "The camera couldn't start. You can type the code instead.",
        );
        setState("error");
      }
    };

    void start();
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [facing, handlePayload, stopCamera]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn } as MediaTrackConstraintSet] });
      setTorchOn(!torchOn);
    } catch {
      setTorchSupported(false);
    }
  };

  return (
    <div
      ref={modal.dialogRef}
      {...modal.dialogProps}
      className="fixed inset-0 z-[70] flex flex-col bg-black text-white safe-area-dialog"
      aria-label="Scan a room QR code"
    >
      <div className="flex items-center justify-between py-2">
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-2xl bg-gradient-to-br from-cyan-400/25 to-violet-500/25 text-cyan-300 ring-1 ring-cyan-300/30">
            <QrCode className="h-5 w-5" />
          </span>
          <div>
            <div className="text-[11px] font-bold uppercase tracking-[.18em] text-cyan-300">Scan QR code</div>
            <div className="text-sm text-zinc-400">Join a room with your camera</div>
          </div>
        </div>
        <button
          onClick={() => {
            stopCamera();
            onClose();
          }}
          aria-label="Close scanner"
          className="grid h-11 w-11 place-items-center rounded-full bg-white/10 hover:bg-white/20"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="relative mx-auto w-full max-w-md flex-1 overflow-hidden rounded-3xl bg-zinc-950 shadow-[0_24px_60px_rgba(0,0,0,0.6)] ring-1 ring-white/10 sm:max-h-[70dvh]">
        <video ref={videoRef} playsInline muted className="absolute inset-0 h-full w-full object-cover" />

        {state !== "error" && <Viewfinder state={state} />}

        {state === "starting" && (
          <div className="absolute inset-0 grid place-items-center text-sm text-zinc-300">Starting camera…</div>
        )}

        {state === "error" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <span className="grid h-14 w-14 place-items-center rounded-2xl bg-rose-500/15 text-rose-300">
              <CameraOff className="h-7 w-7" />
            </span>
            <p className="max-w-xs text-sm leading-6 text-zinc-300">{error}</p>
            <button
              onClick={onClose}
              className="mt-1 min-h-11 rounded-xl bg-cyan-400 px-5 py-2.5 text-sm font-bold text-black hover:bg-cyan-300"
            >
              Type the code instead
            </button>
          </div>
        )}
      </div>

      <div className="mx-auto flex w-full max-w-md flex-col items-center gap-3 py-4">
        <p
          className={`rounded-full border px-4 py-2 text-center text-sm font-semibold transition-colors duration-200 ${
            state === "found"
              ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
              : "border-white/10 bg-white/[0.06] text-zinc-200"
          }`}
          role="status"
        >
          {state === "found" ? `✓ Found room ${foundCode} — joining…` : hint}
        </p>
        <p className="text-center text-xs text-zinc-400">Hold steady and fit the whole QR inside the frame.</p>
        {(torchSupported || hasMultipleCameras) && state === "scanning" && (
          <div className="flex gap-2">
            {torchSupported && (
              <button
                onClick={() => void toggleTorch()}
                className="flex min-h-11 items-center gap-2 rounded-full bg-white/10 px-4 py-2.5 text-sm font-semibold ring-1 ring-white/10 transition-transform duration-150 hover:bg-white/20 active:scale-95"
              >
                {torchOn ? <FlashlightOff className="h-4 w-4" /> : <Flashlight className="h-4 w-4" />}
                {torchOn ? "Torch off" : "Torch"}
              </button>
            )}
            {hasMultipleCameras && (
              <button
                onClick={() => setFacing((f) => (f === "environment" ? "user" : "environment"))}
                className="flex min-h-11 items-center gap-2 rounded-full bg-white/10 px-4 py-2.5 text-sm font-semibold ring-1 ring-white/10 transition-transform duration-150 hover:bg-white/20 active:scale-95"
              >
                <RefreshCw className="h-4 w-4" /> Switch camera
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
