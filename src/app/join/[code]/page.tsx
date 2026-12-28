"use client";

import React, { useEffect, useState, use } from "react";
import { useRouter } from "next/navigation";
import { BrandLogo, BrandMark } from "@/components/brand-logo";
import { JoinRoomCard } from "@/components/join-room-card";
import { AnimatedBackground } from "@/components/ui/animated-background";
import { ClientSession, PublicRoomInfo } from "@/types";
import { clearRoomSession, getRoomSession } from "@/lib/session-storage";
import { Loader2, AlertCircle, History, RotateCcw, UserPlus } from "lucide-react";
import { fetchWithTimeout, isFetchTimeoutError, POLL_TIMEOUT_MS, REQUEST_TIMEOUT_MESSAGE } from "@/lib/fetch-with-timeout";

function normalizeRoomInfo(data: unknown, code: string): PublicRoomInfo | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  const raw =
    record.room && typeof record.room === "object"
      ? (record.room as Record<string, unknown>)
      : record;
  if (typeof raw.title !== "string") return null;
  const roomCode =
    typeof raw.code === "string" ? raw.code : typeof raw.roomCode === "string" ? raw.roomCode : code;
  return {
    code: roomCode,
    roomCode,
    title: raw.title,
    capacity: (typeof raw.capacity === "number" ? raw.capacity : 6) as PublicRoomInfo["capacity"],
    status: raw.status === "locked" || raw.status === "ended" ? raw.status : "active",
    participantCount: typeof raw.participantCount === "number" ? raw.participantCount : 0,
    hasPassword: raw.hasPassword === true,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : undefined,
    expiresAt: typeof raw.expiresAt === "string" ? raw.expiresAt : undefined,
    hostName: typeof raw.hostName === "string" ? raw.hostName : undefined,
    participants: Array.isArray(raw.participants)
      ? (raw.participants as PublicRoomInfo["participants"])
      : undefined,
  };
}

export default function JoinRoomPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const router = useRouter();
  const { code } = use(params);
  const [room, setRoom] = useState<PublicRoomInfo | null>(null);
  const [existingSession, setExistingSession] = useState<ClientSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Transient failures (network/timeout/5xx) get a Retry button;
  // terminal ones (not found/ended/expired) do not.
  const [errorRetryable, setErrorRetryable] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [fastEntry] = useState(
    () =>
      typeof window !== "undefined" &&
      /[?&](scan|fast)=1(?:&|$)/.test(window.location.search),
  );
  const [autoResumeCancelled, setAutoResumeCancelled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setErrorRetryable(false);
    // Never auto-redirect into the room: a stored session may belong to
    // another tab/person on this browser. Offer an explicit choice instead.
    setExistingSession(getRoomSession(code));

    const fetchRoom = async () => {
      try {
        const res = await fetchWithTimeout(`/api/rooms/${encodeURIComponent(code)}`, {}, POLL_TIMEOUT_MS);
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok) {
          const errorCode = data?.code || data?.error;
          if (errorCode === "ROOM_NOT_FOUND" || res.status === 404) {
            setError("This Adda does not exist. Check the link or room code.");
          } else if (errorCode === "ROOM_ENDED") {
            setError("This Adda has ended.");
          } else if (errorCode === "ROOM_EXPIRED") {
            setError("This Adda has expired.");
          } else {
            setError("Failed to load room details. Please try again.");
            setErrorRetryable(true);
          }
          return;
        }
        const normalized = normalizeRoomInfo(data, code);
        if (!normalized) {
          setError("Failed to load room details. Please try again.");
          setErrorRetryable(true);
          return;
        }
        setRoom(normalized);
      } catch (err) {
        if (!cancelled) {
          setError(
            isFetchTimeoutError(err)
              ? REQUEST_TIMEOUT_MESSAGE
              : "Network error loading room. Check your connection and retry.",
          );
          setErrorRetryable(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void fetchRoom();
    return () => {
      cancelled = true;
    };
  }, [code, loadAttempt]);

  // QR scan / code entry with a saved session: go straight back in,
  // with a brief cancellable splash instead of the choice dialog.
  useEffect(() => {
    if (!fastEntry || !existingSession || autoResumeCancelled || loading || error) return;
    const timer = window.setTimeout(
      () => router.push(`/room/${encodeURIComponent(code)}`),
      700,
    );
    return () => window.clearTimeout(timer);
  }, [fastEntry, existingSession, autoResumeCancelled, loading, error, code, router]);

  const joinAsNewPerson = () => {
    clearRoomSession(code);
    setExistingSession(null);
  };

  return (
    <AnimatedBackground variant="rich" className="min-h-[100dvh] text-white flex flex-col">
      <header className="border-b border-[#1a1a1a] bg-black/70 backdrop-blur-md px-6 py-4 flex items-center justify-between">
        <BrandLogo size="md" />
      </header>

      <main className="flex-1 flex items-center justify-center p-4">
        {loading ? (
          <div className="flex flex-col items-center gap-3" role="status">
            <BrandMark size={48} pulse />
            <Loader2 className="w-5 h-5 text-brand animate-spin" />
            <p className="text-sm text-gray-400">Loading room info...</p>
          </div>
        ) : error ? (
          <div className="w-full max-w-md p-6 rounded-2xl bg-[#111111] border border-[#2a2a2a] text-center shadow-2xl">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-400 border border-rose-500/20 flex items-center justify-center mx-auto mb-4">
              <AlertCircle className="w-6 h-6" />
            </div>
            <h2 className="text-lg font-bold text-white mb-2">Room Unavailable</h2>
            <p className="text-xs text-gray-400 mb-6" role="alert">{error}</p>
            <div className="flex flex-wrap justify-center gap-2">
              {errorRetryable && (
                <button
                  onClick={() => setLoadAttempt((attempt) => attempt + 1)}
                  className="flex min-h-11 items-center gap-1.5 px-5 py-2.5 rounded-xl bg-brand hover:bg-cyan-300 text-black font-semibold text-xs"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Retry
                </button>
              )}
              <button
                onClick={() => router.push("/")}
                className={`min-h-11 px-5 py-2.5 rounded-xl font-semibold text-xs ${errorRetryable ? "bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-200" : "bg-brand hover:bg-cyan-300 text-black"}`}
              >
                Return Home
              </button>
            </div>
          </div>
        ) : existingSession && fastEntry && !autoResumeCancelled ? (
          <div className="w-full max-w-md p-6 rounded-2xl bg-[#111111] border border-[#2a2a2a] text-center shadow-2xl" role="status">
            <Loader2 className="w-7 h-7 text-brand animate-spin mx-auto mb-3" />
            <p className="text-sm text-gray-200">
              Joining {room ? <strong>{room.title}</strong> : "room"} as {existingSession.displayName}…
            </p>
            <button
              onClick={() => setAutoResumeCancelled(true)}
              className="mt-4 min-h-11 px-4 py-2 rounded-xl bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-200 text-xs font-semibold"
            >
              Cancel
            </button>
          </div>
        ) : existingSession ? (
          <div
            className="w-full max-w-md p-6 rounded-2xl bg-[#111111] border border-[#2a2a2a] shadow-2xl"
            role="dialog"
            aria-modal="true"
            aria-labelledby="existing-session-title"
          >
            <h2 id="existing-session-title" className="text-lg font-bold text-white mb-2">
              You already joined this room
            </h2>
            <p className="text-xs text-gray-400 mb-6">
              This browser has a saved session for{" "}
              <strong className="text-gray-200">{existingSession.displayName}</strong>
              {room ? (
                <>
                  {" "}in <strong className="text-gray-200">{room.title}</strong>
                </>
              ) : null}
              . Resuming will disconnect any other tab using the same session.
            </p>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => router.push(`/room/${encodeURIComponent(code)}`)}
                className="w-full px-5 py-3 rounded-xl bg-brand hover:bg-cyan-300 text-black font-bold text-sm flex items-center justify-center gap-2"
              >
                <History className="w-4 h-4" />
                Resume as {existingSession.displayName}
              </button>
              <button
                onClick={joinAsNewPerson}
                className="w-full px-5 py-3 rounded-xl bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-200 font-semibold text-sm flex items-center justify-center gap-2"
              >
                <UserPlus className="w-4 h-4" />
                Join as a new person
              </button>
            </div>
          </div>
        ) : room ? (
          <JoinRoomCard room={room} autoJoin={fastEntry} />
        ) : null}
      </main>
    </AnimatedBackground>
  );
}
