"use client";

import React, { useState, useEffect, useRef } from "react";
import QRCode from "qrcode";
import { Copy, Check, Share2, X, QrCode } from "lucide-react";
import { useModalDialog } from "@/components/ui/use-modal-dialog";

interface InviteModalProps {
  isOpen: boolean;
  onClose: () => void;
  roomCode: string;
  roomTitle: string;
  /** When known, warn that invitees still cannot get in / need the password. */
  isLocked?: boolean;
  hasPassword?: boolean;
}

export function InviteModal({ isOpen, onClose, roomCode, roomTitle, isLocked, hasPassword }: InviteModalProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [qrError, setQrError] = useState(false);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const modal = useModalDialog(isOpen, onClose);

  const inviteUrl = typeof window !== "undefined"
    ? `${window.location.origin}/join/${encodeURIComponent(roomCode)}`
    : `/join/${encodeURIComponent(roomCode)}`;

  useEffect(() => {
    if (isOpen && inviteUrl) {
      setQrDataUrl("");
      setQrError(false);
      QRCode.toDataURL(inviteUrl, {
        width: 240,
        margin: 2,
        color: {
          dark: "#0f172a",
          light: "#ffffff",
        },
      })
        .then((url) => { setQrDataUrl(url); setQrError(false); })
        .catch(() => { setQrDataUrl(""); setQrError(true); });
    }
  }, [isOpen, inviteUrl]);

  useEffect(() => () => { timersRef.current.forEach(clearTimeout); }, []);

  if (!isOpen) return null;

  const copyText = async (text: string, kind: "link" | "code") => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(text);
      setFeedback(kind === "link" ? "Invite link copied." : "Room code copied.");
      if (kind === "link") setCopiedLink(true); else setCopiedCode(true);
      timersRef.current.push(setTimeout(() => { setCopiedLink(false); setCopiedCode(false); }, 2000));
    } catch {
      setFeedback(`Copy failed — select and copy the ${kind === "link" ? "link" : "code"} manually.`);
    }
  };
  const handleCopyLink = () => copyText(inviteUrl, "link");
  const handleCopyCode = () => copyText(roomCode, "code");

  const handleNativeShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Join my Adda: ${roomTitle}`,
          text: `Jump into "${roomTitle}" on AddaRoom! No registration needed.`,
          url: inviteUrl,
        });
      } catch (err: any) {
        if (err?.name !== "AbortError") setFeedback("Sharing failed — copy the invite link instead.");
      }
    } else {
      setFeedback("Sharing is not supported in this browser — copy the invite link instead.");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center safe-area-dialog bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200" {...modal.backdropProps}>
      <div ref={modal.dialogRef} {...modal.dialogProps} aria-label="Invite friends" className="invite-modal relative w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto scrollable-panel rounded-2xl bg-slate-900 border border-slate-800 p-6 shadow-2xl text-slate-100">
        <button
          onClick={onClose}
          aria-label="Close invite dialog"
          className="absolute top-4 right-4 min-w-11 min-h-11 grid place-items-center text-slate-300 hover:text-white rounded-lg hover:bg-slate-800/80 transition-colors"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2 mb-1">
          <div className="p-2 rounded-xl bg-violet-500/10 text-violet-300 border border-violet-400/20">
            <Share2 className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-white">Invite Friends</h3>
            <p className="text-xs text-slate-300">Anyone with this code or link can join unless the room is locked or password-protected.</p>
        {feedback && <p role="status" aria-live="polite" className="mt-3 rounded-xl border border-slate-700 bg-slate-950/60 px-3 py-2 text-xs text-slate-200">{feedback}</p>}
          </div>
        </div>

        {(isLocked || hasPassword) && (
          <p role="alert" className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            {isLocked
              ? "This room is locked — people you invite cannot join until you unlock it in Host Controls."
              : "This room is password-protected — share the password with your invitees separately; the link alone will not let them in."}
          </p>
        )}

        <div className="my-5 p-3 rounded-xl bg-slate-950/60 border border-slate-800">
          <p className="text-xs font-medium text-slate-400 mb-1">Room Title</p>
          <p className="text-sm font-semibold text-white break-words">{roomTitle}</p>
        </div>

        {/* QR Code */}
        {qrError && (
          <p role="alert" className="mb-5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            QR code could not be generated — share the room code or link below instead.
          </p>
        )}
        {!qrError && (
          <div className="flex flex-col items-center justify-center p-4 rounded-xl bg-slate-950/40 border border-slate-800/60 mb-5">
            {qrDataUrl ? (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={qrDataUrl}
                alt={`QR code linking to join room ${roomCode}`}
                className="w-40 h-40 rounded-lg shadow-inner bg-white p-1"
              />
            ) : (
              <div
                role="status"
                aria-label="Generating QR code"
                className="grid w-40 h-40 place-items-center rounded-lg bg-white/5 p-1 text-slate-400"
              >
                <QrCode className="w-8 h-8 animate-pulse" aria-hidden="true" />
              </div>
            )}
            <p className="mt-2 text-[11px] text-slate-400 flex items-center gap-1">
              <QrCode className="w-3.5 h-3.5" /> Scan with mobile phone to join instantly
            </p>
          </div>
        )}

        {/* Room Code */}
        <div className="mb-4">
          <span id="invite-room-code-label" className="block text-xs font-medium text-slate-300 mb-1.5">
            Room Code
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <div aria-labelledby="invite-room-code-label" className="flex-1 min-w-0 break-all px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 font-mono text-sm tracking-widest text-violet-300 font-bold">
              {roomCode}
            </div>
            <button
              onClick={handleCopyCode}
              className="flex min-h-11 shrink-0 items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700/60 transition-colors"
            >
              {copiedCode ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
              {copiedCode ? "Copied" : "Copy"}
            </button>
          </div>
        </div>

        {/* Invite URL */}
        <div className="mb-5">
          <label htmlFor="invite-direct-link" className="block text-xs font-medium text-slate-300 mb-1.5">
            Direct Link
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="invite-direct-link"
              data-autofocus="desktop"
              type="text"
              readOnly
              value={inviteUrl}
              className="min-h-11 flex-1 basis-44 min-w-0 truncate px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200 focus:outline-none select-all"
            />
            <button
              onClick={handleCopyLink}
              className="flex min-h-11 shrink-0 items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl bg-violet-600 hover:bg-violet-500 text-white transition-colors"
            >
              {copiedLink ? <Check className="w-4 h-4 text-white" /> : <Copy className="w-4 h-4" />}
              {copiedLink ? "Copied Link" : "Copy Link"}
            </button>
          </div>
        </div>

        {/* Share Button (if supported) */}
        {typeof navigator !== "undefined" && typeof navigator.share === "function" && (
          <button
            onClick={handleNativeShare}
            className="w-full flex min-h-11 items-center justify-center gap-2 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-sm font-semibold transition-colors border border-slate-700"
          >
            <Share2 className="w-4 h-4" /> Share via Phone App
          </button>
        )}
      </div>
    </div>
  );
}

