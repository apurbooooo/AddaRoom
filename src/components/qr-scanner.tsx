"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { CameraOff, Check, Flashlight, FlashlightOff, RefreshCw, X } from "lucide-react";
import { parseRoomCodeFromQr } from "@/lib/qr-scan";

type ScannerState = "starting" | "scanning" | "found" | "error";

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

  const stopCamera = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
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
      setFoundCode(code);
      setState("found");
      stopCamera();
      window.setTimeout(() => onCode(code), 450);
    },
    [onCode, stopCamera],
  );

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

        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        // ZXing decodes dense/screen QR codes far more reliably than the
        // browser BarcodeDetector or jsQR alone; jsQR stays as backup.
        const [zxing, jsQRModule] = await Promise.all([import("@zxing/library"), import("jsqr")]);
        const reader = new zxing.QRCodeReader();
        const jsQR = jsQRModule.default;
        let lastScanAt = 0;
        let frameCount = 0;

        const loop = (now: number) => {
          if (cancelled || foundRef.current) return;
          rafRef.current = requestAnimationFrame(loop);
          if (now - lastScanAt < 60) return;
          lastScanAt = now;
          if (!video.videoWidth || !ctx) return;
          frameCount += 1;
          // Alternate full frame and center crop: the viewfinder crop can
          // miss a code held off-center, the full frame can miss a small one.
          if (frameCount % 2 === 0) {
            const scale = Math.min(1, 1280 / video.videoWidth);
            canvas.width = Math.round(video.videoWidth * scale);
            canvas.height = Math.round(video.videoHeight * scale);
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          } else {
            const side = Math.min(video.videoWidth, video.videoHeight);
            const out = Math.min(900, side);
            canvas.width = out;
            canvas.height = out;
            ctx.drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, out, out);
          }
          try {
            const source = new zxing.HTMLCanvasElementLuminanceSource(canvas);
            const bitmap = new zxing.BinaryBitmap(new zxing.HybridBinarizer(source));
            const result = reader.decode(bitmap);
            if (result?.getText()) {
              handlePayload(result.getText());
              return;
            }
          } catch {
            // NotFoundException on frames without a code: keep scanning.
          }
          const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const fallback = jsQR(image.data, image.width, image.height, { inversionAttempts: "attemptBoth" });
          if (fallback?.data) handlePayload(fallback.data);
        };
        rafRef.current = requestAnimationFrame(loop);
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

  const corner = "absolute h-9 w-9 border-cyan-300";
  const frameColor = state === "found" ? "border-emerald-400" : "border-cyan-300";

  return (
    <div
      className="fixed inset-0 z-[70] flex flex-col bg-black text-white safe-area-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="Scan a room QR code"
    >
      <div className="flex items-center justify-between py-2">
        <div>
          <div className="text-[11px] font-bold uppercase tracking-[.18em] text-cyan-300">Scan QR code</div>
          <div className="text-sm text-zinc-400">Join a room with your camera</div>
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

      <div className="relative mx-auto w-full max-w-md flex-1 overflow-hidden rounded-3xl bg-zinc-950 sm:max-h-[70dvh]">
        <video ref={videoRef} playsInline muted className="absolute inset-0 h-full w-full object-cover" />

        {state !== "error" && (
          <>
            {/* Dimmed surroundings with a clear viewfinder window */}
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="relative aspect-square w-[min(72vw,320px)] rounded-[28px] shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]">
                <span className={`${corner} ${frameColor} left-0 top-0 rounded-tl-[28px] border-l-4 border-t-4`} />
                <span className={`${corner} ${frameColor} right-0 top-0 rounded-tr-[28px] border-r-4 border-t-4`} />
                <span className={`${corner} ${frameColor} bottom-0 left-0 rounded-bl-[28px] border-b-4 border-l-4`} />
                <span className={`${corner} ${frameColor} bottom-0 right-0 rounded-br-[28px] border-b-4 border-r-4`} />
                {state === "scanning" && (
                  <span className="qr-scanline absolute left-3 right-3 h-0.5 rounded bg-gradient-to-r from-transparent via-cyan-300 to-transparent shadow-[0_0_12px_rgba(103,232,249,0.9)]" />
                )}
                {state === "found" && (
                  <span className="absolute inset-0 grid place-items-center">
                    <span className="grid h-16 w-16 place-items-center rounded-full bg-emerald-400 text-black shadow-[0_0_30px_rgba(52,211,153,0.7)]">
                      <Check className="h-8 w-8" strokeWidth={3} />
                    </span>
                  </span>
                )}
              </div>
            </div>
          </>
        )}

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
              className="mt-1 rounded-xl bg-cyan-400 px-5 py-2.5 text-sm font-bold text-black hover:bg-cyan-300"
            >
              Type the code instead
            </button>
          </div>
        )}
      </div>

      <div className="mx-auto flex w-full max-w-md flex-col items-center gap-3 py-4">
        <p className="text-center text-sm font-medium text-zinc-200" role="status">
          {state === "found" ? `Found room ${foundCode} — joining…` : hint}
        </p>
        <p className="text-center text-xs text-zinc-500">Hold steady and fit the whole QR inside the frame.</p>
        {(torchSupported || hasMultipleCameras) && state === "scanning" && (
          <div className="flex gap-2">
            {torchSupported && (
              <button
                onClick={() => void toggleTorch()}
                className="flex items-center gap-2 rounded-full bg-white/10 px-4 py-2.5 text-sm font-semibold hover:bg-white/20"
              >
                {torchOn ? <FlashlightOff className="h-4 w-4" /> : <Flashlight className="h-4 w-4" />}
                {torchOn ? "Torch off" : "Torch"}
              </button>
            )}
            {hasMultipleCameras && (
              <button
                onClick={() => setFacing((f) => (f === "environment" ? "user" : "environment"))}
                className="flex items-center gap-2 rounded-full bg-white/10 px-4 py-2.5 text-sm font-semibold hover:bg-white/20"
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
