"use client";

import React, { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Users, Sparkles, X, Loader2 } from "lucide-react";
import { RoomCapacity } from "@/types";
import { saveRoomSession } from "@/lib/session-storage";
import { PreJoinPreview } from "@/components/pre-join-preview";
import { AvatarPicker } from "@/components/avatar/avatar-picker";
import { AvatarPortrait } from "@/components/avatar/avatar-portrait";
import { DEFAULT_AVATAR_ID, getSavedAvatarId, getSavedDisplayName, saveDisplayName } from "@/lib/avatar-catalog";
import { useModalDialog } from "@/components/ui/use-modal-dialog";
import { fetchWithRetry, isFetchTimeoutError, REQUEST_TIMEOUT_MESSAGE } from "@/lib/fetch-with-timeout";

interface CreateRoomModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function CreateRoomModal({ isOpen, onClose }: CreateRoomModalProps) {
  const router = useRouter();
  const [title, setTitle] = useState(() => `${new Date().toLocaleDateString(undefined, { weekday: "long" })} Adda`);
  const [hostName, setHostName] = useState(() => getSavedDisplayName());
  const [capacity, setCapacity] = useState<RoomCapacity>(6);
  const [avatar, setAvatar] = useState<string>(() => getSavedAvatarId() || DEFAULT_AVATAR_ID);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ title?: string; hostName?: string }>({});
  const [showPreview, setShowPreview] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const submittingRef = useRef(false);
  const modal = useModalDialog(isOpen && !showPreview, onClose);

  if (!isOpen) return null;

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const errors: { title?: string; hostName?: string } = {};
    if (!title.trim()) errors.title = "Room title is required.";
    if (!hostName.trim()) errors.hostName = "Display name is required.";
    setFieldErrors(errors);
    if (errors.title || errors.hostName) {
      setError(null);
      document.getElementById(errors.title ? "create-room-title" : "create-room-name")?.focus();
      return;
    }
    saveDisplayName(hostName);

    setError(null);
    setShowPreview(true);
  };

  const completeCreate = async (cameraEnabled: boolean, micEnabled: boolean) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setShowPreview(false);
    setLoading(true);
    try {
      const res = await fetchWithRetry(
        "/api/rooms",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: title.trim(),
            hostName: hostName.trim(),
            capacity,
            avatar,
          }),
        },
        { onRetry: () => setRetrying(true) },
      );

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.session || !data?.room?.roomCode) {
        throw new Error(data?.message || data?.error || `Failed to create room (HTTP ${res.status}). Please try again.`);
      }
      saveDisplayName(hostName);

      // Persist session
      saveRoomSession(data.session);
      sessionStorage.setItem(`addaroom:join-media:${data.room.roomCode}`, JSON.stringify({ cameraEnabled, micEnabled }));

      // Navigate to the created room
      router.push(`/room/${encodeURIComponent(data.room.roomCode)}`);
    } catch (err: any) {
      setError(isFetchTimeoutError(err) ? REQUEST_TIMEOUT_MESSAGE : err?.message || "Failed to create room. Please try again.");
      setLoading(false);
      setRetrying(false);
      submittingRef.current = false;
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center safe-area-dialog bg-black/80 backdrop-blur-sm animate-in fade-in duration-150" {...modal.backdropProps}>
      {showPreview && <PreJoinPreview displayName={hostName.trim()} roomTitle={title.trim()} onJoin={completeCreate} onCancel={() => setShowPreview(false)} />}
      <div ref={modal.dialogRef} {...modal.dialogProps} aria-label="Create a room" className="relative w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto scrollable-panel rounded-2xl bg-[#111111] border border-[#2a2a2a] p-6 shadow-2xl text-white">
        <button
          onClick={onClose}
          aria-label="Close create room dialog"
          className="absolute top-4 right-4 min-w-11 min-h-11 grid place-items-center text-gray-300 hover:text-white rounded-lg hover:bg-[#1a1a1a] transition-colors"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2 mb-2">
          <div className="p-2.5 rounded-xl bg-brand/10 text-brand border border-brand/20">
            <Sparkles className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-white">Create an Adda</h3>
            <p className="text-xs text-gray-300">Instant room for your circle — anyone with the code or link can join; lock it or add a password from Host Controls.</p>
          </div>
        </div>

        {error && (
          <div role="alert" className="my-3 p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs">
            {error}
          </div>
        )}

        <form onSubmit={handleCreate} noValidate className="space-y-4 mt-4">
          {/* Room Title */}
          <div>
            <label htmlFor="create-room-title" className="block text-xs font-semibold text-gray-300 mb-1.5">
              Room Title
            </label>
            <input
              id="create-room-title"
              data-autofocus
              autoComplete="off"
              type="text"
              aria-required="true"
              aria-invalid={fieldErrors.title ? true : undefined}
              aria-describedby={fieldErrors.title ? "create-room-title-error" : undefined}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setFieldErrors((previous) => ({ ...previous, title: undefined }));
              }}
              placeholder="e.g. Movie Watch Party, Studio Hangout..."
              maxLength={60}
              className="min-h-11 w-full px-3.5 py-2.5 rounded-xl bg-black border border-[#2a2a2a] text-sm text-white placeholder-gray-400 focus:outline-none focus:border-brand transition-colors"
            />
            {fieldErrors.title && (
              <p id="create-room-title-error" role="alert" className="mt-1.5 text-xs text-rose-300">
                {fieldErrors.title}
              </p>
            )}
          </div>

          {/* Host Name & Avatar */}
          <div>
            <label htmlFor="create-room-name" className="block text-xs font-semibold text-gray-300 mb-1.5">
              Your Display Name
            </label>
            <div className="flex items-center gap-2.5">
              <input
                id="create-room-name"
                autoComplete="nickname"
                type="text"
                aria-required="true"
                aria-invalid={fieldErrors.hostName ? true : undefined}
                aria-describedby={fieldErrors.hostName ? "create-room-name-error" : undefined}
                value={hostName}
                onChange={(e) => {
                  setHostName(e.target.value);
                  setFieldErrors((previous) => ({ ...previous, hostName: undefined }));
                }}
                placeholder="What should friends call you?"
                maxLength={30}
                className="min-h-11 min-w-0 flex-1 px-3.5 py-2.5 rounded-xl bg-black border border-[#2a2a2a] text-sm text-white placeholder-gray-400 focus:outline-none focus:border-brand transition-colors"
              />
              <div className="flex-shrink-0" title="Selected avatar preview">
                <AvatarPortrait avatarId={avatar} size={44} className="border border-[#2a2a2a]" />
              </div>
            </div>
            {fieldErrors.hostName && (
              <p id="create-room-name-error" role="alert" className="mt-1.5 text-xs text-rose-300">
                {fieldErrors.hostName}
              </p>
            )}
          </div>

          {/* User-Selectable Avatar Gallery */}
          <AvatarPicker selectedId={avatar} onSelect={setAvatar} />

          {/* Capacity Options: 2-6 people */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-semibold text-gray-300">
                Max Capacity (including you)
              </label>
              <span className="text-[11px] text-gray-300 flex items-center gap-1">
                <Users className="w-3 h-3" /> Intimate friend group
              </span>
            </div>
            <div className="grid grid-cols-5 gap-2" role="group" aria-label="Max capacity">
              {([2, 3, 4, 5, 6] as const).map((cap) => (
                <button
                  key={cap}
                  type="button"
                  aria-pressed={capacity === cap}
                  aria-label={`Capacity ${cap} people`}
                  onClick={() => setCapacity(cap)}
                  className={`min-h-11 py-2.5 rounded-xl border text-center transition-all ${
                    capacity === cap
                      ? "bg-brand border-brand text-black font-bold shadow-md shadow-brand/20"
                      : "bg-black border-[#2a2a2a] text-gray-400 hover:border-[#3a3a3a] hover:text-gray-200"
                  }`}
                >
                  <span className="block text-sm">{cap}</span>
                  <span className="block text-[10px] opacity-75">People</span>
                </button>
              ))}
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full mt-2 py-3 rounded-xl bg-brand hover:bg-cyan-300 text-black font-bold text-sm shadow-lg shadow-brand/25 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            {loading ? (retrying ? "Connecting… retrying" : "Creating Adda...") : "Enter Your Room"}
          </button>
        </form>
      </div>
    </div>
  );
}
