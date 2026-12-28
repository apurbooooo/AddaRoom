"use client";

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Users, Lock, LogIn, Loader2, AlertCircle, KeyRound, Eye, EyeOff } from "lucide-react";
import type { RoomCapacity, RoomStatus } from "@/types";
import { saveRoomSession } from "@/lib/session-storage";
import { PreJoinPreview } from "@/components/pre-join-preview";
import { AvatarPicker } from "@/components/avatar/avatar-picker";
import { AvatarPortrait } from "@/components/avatar/avatar-portrait";
import { DEFAULT_AVATAR_ID, getSavedAvatarId, getSavedDisplayName, saveDisplayName } from "@/lib/avatar-catalog";
import { fetchWithRetry, isFetchTimeoutError, REQUEST_TIMEOUT_MESSAGE } from "@/lib/fetch-with-timeout";

// Minimal public room shape from GET /api/rooms/[code]; roomCode/hostName
// are optional so the card works whether or not the API includes them.
interface JoinRoomInfo {
  title: string;
  status: RoomStatus;
  capacity: RoomCapacity;
  hasPassword: boolean;
  participantCount: number;
  roomCode?: string;
  hostName?: string;
}

interface JoinRoomCardProps {
  room: JoinRoomInfo;
  /** Arrived via QR scan / code entry: join immediately with saved profile. */
  autoJoin?: boolean;
}

export function JoinRoomCard({ room, autoJoin = false }: JoinRoomCardProps) {
  const router = useRouter();
  const [displayName, setDisplayName] = useState(() => getSavedDisplayName());
  const [avatar, setAvatar] = useState<string>(() => getSavedAvatarId() || DEFAULT_AVATAR_ID);
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ displayName?: string; password?: string }>({});
  const [showPreview, setShowPreview] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [autoJoinCancelled, setAutoJoinCancelled] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const submittingRef = useRef(false);
  const roomCode =
    room.roomCode ??
    (typeof window !== "undefined"
      ? decodeURIComponent(window.location.pathname.split("/").filter(Boolean).pop() ?? "")
      : "");

  const isFull = room.participantCount >= room.capacity;
  const isLocked = room.status === "locked";
  const isEnded = room.status === "ended";

  const handleJoin = (e: React.FormEvent) => {
    e.preventDefault();
    const errors: { displayName?: string; password?: string } = {};
    if (!displayName.trim()) errors.displayName = "Display name is required.";
    if (room.hasPassword && !password.trim()) {
      errors.password = "This room requires a password — please enter it.";
    }
    setFieldErrors(errors);
    if (errors.displayName || errors.password) {
      setError(null);
      document
        .getElementById(errors.displayName ? "join-display-name" : "join-room-password")
        ?.focus();
      return;
    }
    saveDisplayName(displayName);
    setError(null);
    setShowPreview(true);
  };

  const completeJoin = async (cameraEnabled: boolean, micEnabled: boolean) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setShowPreview(false);
    setLoading(true);
    setError(null);

    try {
      const res = await fetchWithRetry(
        `/api/rooms/${encodeURIComponent(roomCode)}/join`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            displayName: displayName.trim(),
            avatar,
            ...(room.hasPassword ? { password: password.trim() } : {}),
          }),
        },
        { onRetry: () => setRetrying(true) },
      );

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.session) {
        const code = data?.code || data?.error;
        const byCode: Record<string, string> = {
          WRONG_PASSWORD: "Incorrect password. Please try again.",
          PASSWORD_REQUIRED: "This room requires a password to join.",
          ROOM_ENDED: "This room has ended and can no longer be joined.",
          ROOM_LOCKED: "The host has locked this room to new entries.",
          ROOM_FULL: "This room is full.",
          ROOM_NOT_FOUND: "This room does not exist or has expired.",
        };
        throw new Error(
          (code && byCode[code]) || data?.message || data?.error || `Failed to join room (HTTP ${res.status}). Please try again.`,
        );
      }
      saveDisplayName(displayName);

      saveRoomSession(data.session);
      sessionStorage.setItem(`addaroom:join-media:${roomCode}`, JSON.stringify({ cameraEnabled, micEnabled }));
      router.push(`/room/${encodeURIComponent(roomCode)}`);
    } catch (err: any) {
      setError(isFetchTimeoutError(err) ? REQUEST_TIMEOUT_MESSAGE : err?.message || "Failed to join room. Please try again.");
      setLoading(false);
      setRetrying(false);
      setAutoJoinCancelled(true);
      submittingRef.current = false;
    }
  };

  // Fast entry (QR scan / code): saved profile + no password -> join now,
  // mic/camera off (same defaults as pre-join preview).
  const canAutoJoin =
    autoJoin && !autoJoinCancelled && !room.hasPassword && !isFull && !isLocked && !isEnded &&
    displayName.trim().length > 0;
  useEffect(() => {
    if (!canAutoJoin) return;
    const timer = window.setTimeout(() => void completeJoin(false, false), 500);
    return () => window.clearTimeout(timer);
    // completeJoin is stable enough for this one-shot; submittingRef guards dupes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canAutoJoin]);

  if (canAutoJoin || (autoJoin && loading && !autoJoinCancelled)) {
    return (
      <div className="w-full max-w-md rounded-2xl bg-[#111111] border border-[#2a2a2a] p-6 shadow-2xl text-white text-center" role="status">
        <div className="flex justify-center mb-3">
          <AvatarPortrait avatarId={avatar} size={56} className="border border-[#2a2a2a]" />
        </div>
        <Loader2 className="w-6 h-6 text-brand animate-spin mx-auto mb-3" />
        <p className="text-sm text-gray-200">
          {retrying ? "Connecting… retrying" : <>Joining <strong>{room.title}</strong> as {displayName.trim()}…</>}
        </p>
        <button
          onClick={() => setAutoJoinCancelled(true)}
          disabled={loading}
          className="mt-4 min-h-11 px-4 py-2 rounded-xl bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-200 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading ? "Joining…" : "Change name / avatar"}
        </button>
      </div>
    );
  }

  return (
    <div className="w-full max-w-md rounded-2xl bg-[#111111] border border-[#2a2a2a] p-6 shadow-2xl text-white">
      {showPreview && <PreJoinPreview displayName={displayName.trim()} roomTitle={room.title} onJoin={completeJoin} onCancel={() => setShowPreview(false)} />}
      {/* Room Overview Banner */}
      <div className="p-4 rounded-xl bg-black border border-[#2a2a2a] mb-5">
        <span className="text-[11px] font-bold uppercase tracking-wider text-brand">
          Room invite
        </span>
        <h2 className="text-xl font-bold text-white mt-0.5">{room.title}</h2>
        <div className="flex items-center gap-3 mt-2 text-xs text-gray-400">
          {room.hostName && (<><span>Host: <strong className="text-gray-200">{room.hostName}</strong></span><span>•</span></>)}
          <span className="flex items-center gap-1">
            <Users className="w-3.5 h-3.5" />
            <strong className={isFull ? "text-rose-400" : "text-emerald-400"}>
              {room.participantCount} / {room.capacity}
            </strong>
          </span>
        </div>
      </div>

      {/* Capacity & Lock Status alerts */}
      {isFull && (
        <div role="alert" className="mb-4 p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span>
            <strong>Room Full:</strong> This room has reached its maximum capacity of {room.capacity} participants.
          </span>
        </div>
      )}

      {isLocked && !isFull && (
        <div role="alert" className="mb-4 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center gap-2">
          <Lock className="w-4 h-4 flex-shrink-0" />
          <span>
            <strong>Room Locked:</strong> The host has temporarily locked this room to new entries.
          </span>
        </div>
      )}

      {isEnded && (
        <div className="mb-4 p-3.5 rounded-xl bg-[#1a1a1a] border border-[#2a2a2a] text-gray-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span>
            <strong>Room Ended:</strong> This Adda session has concluded.
          </span>
        </div>
      )}

      {error && (
        <div role="alert" className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs">
          {error}
        </div>
      )}

      {/* Join Form */}
      {!isFull && !isLocked && !isEnded && (
        <form onSubmit={handleJoin} noValidate className="space-y-4">
          <div>
            <label htmlFor="join-display-name" className="block text-xs font-semibold text-gray-300 mb-1.5">
              Your Display Name
            </label>
            <div className="flex items-center gap-2.5">
              <input
                id="join-display-name"
                autoComplete="nickname"
                type="text"
                aria-required="true"
                aria-invalid={fieldErrors.displayName ? true : undefined}
                aria-describedby={fieldErrors.displayName ? "join-display-name-error" : undefined}
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value);
                  setFieldErrors((previous) => ({ ...previous, displayName: undefined }));
                }}
                placeholder="Enter your name to join..."
                maxLength={30}
                className="min-h-11 min-w-0 flex-1 px-3.5 py-2.5 rounded-xl bg-black border border-[#2a2a2a] text-sm text-white placeholder-gray-400 focus:outline-none focus:border-brand transition-colors"
              />
              <div className="flex-shrink-0" title="Selected avatar preview">
                <AvatarPortrait avatarId={avatar} size={44} className="border border-[#2a2a2a]" />
              </div>
            </div>
            {fieldErrors.displayName && (
              <p id="join-display-name-error" role="alert" className="mt-1.5 text-xs text-rose-300">
                {fieldErrors.displayName}
              </p>
            )}
          </div>

          {/* User-Selectable Avatar Gallery */}
          <AvatarPicker selectedId={avatar} onSelect={setAvatar} />

          {/* Password field — only shown when room has a password set */}
          {room.hasPassword && (
            <div>
              <label htmlFor="join-room-password" className="block text-xs font-semibold text-gray-300 mb-1.5 flex items-center gap-1.5">
                <KeyRound className="w-3 h-3" />
                Room Password
              </label>
              <div className="relative">
              <input
                id="join-room-password"
                autoComplete="current-password"
                type={showPassword ? "text" : "password"}
                aria-required="true"
                aria-invalid={fieldErrors.password ? true : undefined}
                aria-describedby={fieldErrors.password ? "join-room-password-error" : undefined}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setFieldErrors((previous) => ({ ...previous, password: undefined }));
                }}
                placeholder="Enter room password..."
                className="min-h-11 w-full px-3.5 py-2.5 pr-11 rounded-xl bg-black border border-[#2a2a2a] text-sm text-white placeholder-gray-400 focus:outline-none focus:border-brand transition-colors"
              />
              <button
                type="button"
                onClick={() => setShowPassword((visible) => !visible)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                className="absolute right-0 top-1/2 grid min-h-11 min-w-11 -translate-y-1/2 place-items-center rounded-xl text-gray-300 hover:text-white"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
              </div>
              {fieldErrors.password && (
                <p id="join-room-password-error" role="alert" className="mt-1.5 text-xs text-rose-300">
                  {fieldErrors.password}
                </p>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 rounded-xl bg-brand hover:bg-cyan-300 text-black font-bold text-sm shadow-lg shadow-brand/25 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
            {loading ? (retrying ? "Connecting… retrying" : "Joining Adda...") : "Join Hangout"}
          </button>
        </form>
      )}
    </div>
  );
}
