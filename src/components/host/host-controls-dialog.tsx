"use client";

import React, { useEffect, useState } from "react";
import { Lock, Unlock, ShieldAlert, UserMinus, Crown, Edit3, X, Check, Activity, Clock, KeyRound, KeySquare, Loader2, Mic, MicOff, Monitor, MonitorOff, Clapperboard, Eye, EyeOff } from "lucide-react";
import { PublicParticipant } from "@/types";
import { AvatarPortrait } from "@/components/avatar/avatar-portrait";
import { useModalDialog } from "@/components/ui/use-modal-dialog";

interface HostControlsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  roomCode: string;
  roomTitle: string;
  isLocked: boolean;
  hasPassword: boolean;
  participants: PublicParticipant[];
  currentParticipantId: string;
  actionError?: string | null;
  sessionDurationSeconds?: number;
  onUpdateLock: (locked: boolean) => Promise<boolean>;
  onUpdateTitle: (title: string) => Promise<boolean>;
  onKickParticipant: (targetParticipantId: string) => Promise<boolean>;
  onMuteParticipant: (targetParticipantId: string, muted: boolean) => Promise<boolean>;
  onSetScreenSharePermission: (targetParticipantId: string, allowed: boolean) => Promise<boolean>;
  onTransferHost: (targetParticipantId: string) => Promise<boolean>;
  onEndRoom: () => Promise<boolean>;
  onSetPassword: (password: string | null) => Promise<boolean>;
  /** Optional toast callback; inline status is shown regardless. */
  onNotify?: (message: string) => void;
  /** Opens the ffmpeg movie-stream dialog (host only). */
  onOpenMovieStream?: () => void;
}

export function HostControlsDialog({
  isOpen,
  onClose,
  roomCode,
  roomTitle,
  isLocked,
  hasPassword,
  participants,
  currentParticipantId,
  actionError,
  sessionDurationSeconds = 0,
  onUpdateLock,
  onUpdateTitle,
  onKickParticipant,
  onMuteParticipant,
  onSetScreenSharePermission,
  onTransferHost,
  onEndRoom,
  onSetPassword,
  onNotify,
  onOpenMovieStream,
}: HostControlsDialogProps) {
  const [editingTitle, setEditingTitle] = useState(false);
  const [newTitle, setNewTitle] = useState(roomTitle);
  const [loadingAction, setLoadingAction] = useState<string | null>(null);
  const [showEndConfirm, setShowEndConfirm] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  // Single feedback slot: a success and an error banner can never stack.
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [confirmKickId, setConfirmKickId] = useState<string | null>(null);
  const [confirmTransferId, setConfirmTransferId] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  // Escape first cancels an open inline confirm (kick/transfer/end)
  // instead of closing the whole dialog underneath it.
  const modal = useModalDialog(isOpen, onClose, {
    onEscape: () => {
      if (confirmKickId) { setConfirmKickId(null); return true; }
      if (confirmTransferId) { setConfirmTransferId(null); return true; }
      if (showEndConfirm) { setShowEndConfirm(false); return true; }
      return false;
    },
  });

  // Resync the title field whenever the dialog opens or the title changes
  // underneath it, so a stale value (e.g. the room code) is never saved.
  useEffect(() => {
    if (isOpen) {
      setNewTitle(roomTitle);
      setEditingTitle(false);
      setShowEndConfirm(false);
      setConfirmKickId(null);
      setConfirmTransferId(null);
      setFeedback(null);
      setPasswordError(null);
      setShowPassword(false);
    }
  }, [isOpen, roomTitle]);

  if (!isOpen) return null;

  const notify = (message: string) => {
    setPasswordError(null);
    setFeedback({ kind: "success", text: message });
    onNotify?.(message);
  };

  // Run a host action and only report success when it actually succeeded.
  // Any prior banner is cleared first so stale feedback never sits next to
  // the new result; failures surface via the parent's actionError banner.
  const runAction = async (
    action: string,
    run: () => Promise<boolean>,
    successMessage: string,
    onSuccess?: () => void,
  ) => {
    setFeedback(null);
    setPasswordError(null);
    setLoadingAction(action);
    try {
      if (await run()) {
        onSuccess?.();
        notify(successMessage);
      }
    } finally {
      setLoadingAction(null);
    }
  };

  const handleSaveTitle = async () => {
    if (!newTitle.trim() || newTitle === roomTitle) {
      setEditingTitle(false);
      return;
    }
    await runAction("title", () => onUpdateTitle(newTitle.trim()), "Room title updated.", () =>
      setEditingTitle(false),
    );
  };

  const handleToggleLock = () =>
    runAction(
      "lock",
      () => onUpdateLock(!isLocked),
      isLocked ? "Room unlocked — anyone with the code/link can join." : "Room locked to new entries.",
    );

  // Kick opens a separate confirmation modal; success feedback comes from
  // the parent once the removal actually completes.
  const handleKick = async (id: string) => {
    setFeedback(null);
    setPasswordError(null);
    setConfirmKickId(null);
    await onKickParticipant(id);
  };

  const handleMute = (id: string, muted: boolean) =>
    runAction(
      `mute_${id}`,
      () => onMuteParticipant(id, muted),
      muted ? "Participant muted." : "Participant can use their microphone again.",
    );

  const handleScreenShare = (id: string, allowed: boolean) =>
    runAction(
      `share_${id}`,
      () => onSetScreenSharePermission(id, allowed),
      allowed ? "Screen sharing allowed for participant." : "Screen sharing disabled for participant.",
    );

  const handleTransfer = (id: string) =>
    runAction(`transfer_${id}`, () => onTransferHost(id), "Host privileges transferred.", () => {
      setConfirmTransferId(null);
      onClose();
    });

  const handleEndRoom = async () => {
    setFeedback(null);
    setPasswordError(null);
    setLoadingAction("end");
    try {
      await onEndRoom();
    } finally {
      setLoadingAction(null);
    }
  };

  const handleSetPassword = async () => {
    const password = newPassword.trim();
    if (!password) return;
    // Validate before any optimistic update or request (server minimum is
    // 4 characters after trimming; see MIN_ROOM_PASSWORD_LENGTH).
    if (password.length < 4) {
      setFeedback(null);
      setPasswordError("Room password must be at least 4 characters.");
      return;
    }
    await runAction("setPassword", () => onSetPassword(password), "Room password set.", () =>
      setNewPassword(""),
    );
  };

  const handleRemovePassword = () =>
    runAction("removePassword", () => onSetPassword(null), "Room password removed.");

  const otherParticipants = participants.filter((p) => p.id !== currentParticipantId);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-150 max-sm:items-end max-sm:p-0 safe-area-dialog-top" {...modal.backdropProps}>
      <div ref={modal.dialogRef} {...modal.dialogProps} aria-label="Host controls" className="relative w-full max-w-lg rounded-2xl bg-[#111111] border border-[#2a2a2a] p-6 shadow-2xl text-white max-h-[90dvh] overflow-y-auto scrollable-panel max-sm:max-w-none max-sm:rounded-t-3xl max-sm:rounded-b-none max-sm:border-b-0 max-sm:px-4 max-sm:pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
        <button
          onClick={onClose}
                  className="absolute top-3 right-3 min-w-11 min-h-11 grid place-items-center text-gray-400 hover:text-white rounded-lg hover:bg-[#1a1a1a] transition-colors"
          aria-label="Close host controls"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2 mb-4">
          <div className="p-2.5 rounded-xl bg-violet-500/10 text-violet-300 border border-violet-400/20">
            <Crown className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-white">Host Controls</h3>
            <p className="text-xs text-gray-300">Manage room permissions and participants · Room <span className="font-mono">{roomCode}</span></p>
          </div>
        </div>

        {actionError ? (
          <p className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200" role="alert">{actionError}</p>
        ) : feedback ? (
          <p
            className={`mb-4 rounded-xl border px-3 py-2 text-xs ${
              feedback.kind === "error"
                ? "border-rose-500/30 bg-rose-500/10 text-rose-200"
                : "border-brand/30 bg-brand/10 text-brand"
            }`}
            role={feedback.kind === "error" ? "alert" : "status"}
            aria-live="polite"
          >
            {feedback.text}
          </p>
        ) : null}

        {/* Room Title Edit */}
        <div className="mb-5 p-3.5 rounded-xl bg-black border border-[#2a2a2a]">
          <label htmlFor="host-room-title" className="block text-xs font-semibold text-gray-300 mb-1">Room Title</label>
          {editingTitle ? (
            <div className="flex items-center gap-2 mt-1">
              <input
                id="host-room-title"
                autoFocus
                autoComplete="off"
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                maxLength={60}
                className="min-h-11 min-w-0 flex-1 px-3 py-1.5 rounded-lg bg-[#111111] border border-[#2a2a2a] text-xs text-white focus:outline-none focus:border-brand"
              />
              <button
                aria-label="Save room title"
                onClick={handleSaveTitle}
                disabled={loadingAction === "title"}
                className="grid min-h-11 min-w-11 place-items-center rounded-lg bg-brand hover:bg-cyan-300 text-black"
              >
                <Check className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-white">{roomTitle}</span>
              <button
                onClick={() => setEditingTitle(true)}
                className="flex min-h-11 items-center gap-1 px-2 text-xs text-brand hover:text-cyan-300"
              >
                <Edit3 className="w-3.5 h-3.5" /> Edit
              </button>
            </div>
          )}
        </div>

        {/* Lock Room Toggle */}
        <div className="flex items-center justify-between p-3.5 rounded-xl bg-black border border-[#2a2a2a] mb-5">
          <div className="flex items-center gap-3">
            <div className={`p-2 rounded-lg ${isLocked ? "bg-rose-500/20 text-rose-400" : "bg-emerald-500/20 text-emerald-400"}`}>
              {isLocked ? <Lock className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
            </div>
            <div>
              <p className="text-sm font-semibold text-white">
                {isLocked ? "Room is Locked" : "Room is Unlocked"}
              </p>
              <p className="text-xs text-gray-400">
                {isLocked ? "No new participants can join" : "Anyone with link/code can join"}
              </p>
            </div>
          </div>
          <button
            onClick={handleToggleLock}
            disabled={loadingAction === "lock"}
            className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
              isLocked
                ? "bg-emerald-600 hover:bg-emerald-500 text-white"
                : "bg-rose-600/80 hover:bg-rose-600 text-white"
            }`}
          >
            {isLocked ? "Unlock" : "Lock"}
          </button>
        </div>

        {/* Room Password */}
        <div className="mb-5 p-3.5 rounded-xl bg-black border border-[#2a2a2a]">
          <div className="flex items-center gap-1.5 mb-3">
            <KeyRound className="w-3.5 h-3.5 text-brand" />
            <label htmlFor="host-room-password" className="text-xs font-semibold text-gray-300">Room Password</label>
          </div>
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <div className="relative min-w-0 flex-1 basis-44">
            <input
              id="host-room-password"
              autoComplete="new-password"
              type={showPassword ? "text" : "password"}
              value={newPassword}
              aria-invalid={passwordError ? true : undefined}
              aria-describedby={passwordError ? "host-room-password-error" : undefined}
              onChange={(e) => {
                setNewPassword(e.target.value);
                setPasswordError(null);
              }}
              placeholder="Enter new password..."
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
            <button
              onClick={handleSetPassword}
              disabled={!newPassword.trim() || loadingAction === "setPassword"}
              className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-brand hover:bg-cyan-300 text-black text-xs font-bold disabled:opacity-50 transition-colors min-h-[44px]"
            >
              {loadingAction === "setPassword" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <KeySquare className="w-3.5 h-3.5" />
              )}
              Set
            </button>
            {hasPassword && (
              <button
                onClick={handleRemovePassword}
                disabled={loadingAction === "removePassword"}
                className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 border border-rose-600/40 text-rose-300 text-xs font-semibold disabled:opacity-50 transition-colors min-h-[44px]"
              >
                {loadingAction === "removePassword" ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <X className="w-3.5 h-3.5" />
                )}
                Remove
              </button>
            )}
          </div>
          {passwordError && (
            <p id="host-room-password-error" role="alert" className="mb-2 text-[11px] text-rose-300">
              {passwordError}
            </p>
          )}
          <p className="text-[11px]">
            Status:{" "}
            {hasPassword ? (
              <span className="text-brand font-semibold">Password protected</span>
            ) : (
              <span className="text-gray-300">No password — anyone with the code/link can join</span>
            )}
          </p>
        </div>

        {/* Movie file streaming (ffmpeg / MKV / HEVC) */}
        {onOpenMovieStream && (
          <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-black border border-[#2a2a2a] mb-5">
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-2 rounded-lg bg-brand/10 text-brand">
                <Clapperboard className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white">Stream a movie file</p>
                <p className="text-xs text-gray-400">
                  MKV/HEVC from your computer via ffmpeg — everyone watches in sync.
                </p>
              </div>
            </div>
            <button
              onClick={() => {
                onClose();
                onOpenMovieStream();
              }}
              className="flex-shrink-0 px-3 py-1.5 rounded-xl bg-brand hover:bg-cyan-300 text-black text-xs font-bold transition-colors min-h-[44px]"
            >
              Open
            </button>
          </div>
        )}

        {/* Free Cloud Tier Quota Monitor */}
        <div className="mb-5 p-3.5 rounded-xl bg-black border border-[#2a2a2a]">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-brand" />
              <span className="text-xs font-semibold text-gray-300">Free Cloud Quota Monitor</span>
            </div>
            <span
              className={`text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider ${
                sessionDurationSeconds >= 5400
                  ? "bg-amber-500/20 text-amber-300 border border-amber-500/30"
                  : "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
              }`}
            >
              {sessionDurationSeconds >= 5400 ? "Approaching Advisory" : "Normal Usage"}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs mb-2">
            <div className="p-2 rounded-lg bg-[#111111] border border-[#2a2a2a]">
              <div className="flex items-center gap-1 text-gray-400 mb-0.5 text-[11px]">
                <Clock className="w-3 h-3 text-gray-400" />
                <span>Call Duration</span>
              </div>
              <span className="font-mono font-bold text-white">
                {Math.floor(sessionDurationSeconds / 60)}m {sessionDurationSeconds % 60 < 10 ? "0" : ""}
                {sessionDurationSeconds % 60}s
              </span>
            </div>

            <div className="p-2 rounded-lg bg-[#111111] border border-[#2a2a2a]">
              <span className="block text-gray-400 text-[11px] mb-0.5">Est. Session Consumption</span>
              <span className="font-mono font-bold text-brand">
                {((sessionDurationSeconds / 3600) * (participants.length > 0 ? participants.length : 1)).toFixed(2)}{" "}
                <span className="text-[10px] text-gray-400">part-hrs</span>
              </span>
            </div>
          </div>

          <p className="text-[11px] text-gray-300 leading-tight">
            LiveKit Cloud Build free tier provides 100 participant-hours &amp; 50GB egress/month. No billing is enabled.
          </p>
        </div>

        {/* Participant Moderation */}
        <div className="mb-6">
          <h4 className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-2">
            Other participants ({otherParticipants.length} of {participants.length} in room)
          </h4>

          {otherParticipants.length === 0 ? (
            <p className="text-xs text-gray-300 italic p-3 bg-black/40 rounded-xl border border-[#2a2a2a]">
              No other participants in the room yet. Share the invite link!
            </p>
          ) : (
            <div className="space-y-2">
              {otherParticipants.map((p) => (
                <div
                  key={p.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-black border border-[#2a2a2a] text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <AvatarPortrait avatarId={p.avatar || p.id} size={28} />
                    <span className="min-w-0 font-semibold text-gray-200 break-words" title={p.displayName}>{p.displayName}</span>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    <button
                      onClick={() => handleMute(p.id, !p.isMutedByHost)}
                      disabled={loadingAction === `mute_${p.id}`}
                      className="min-h-11 min-w-11 sm:px-3 rounded-xl bg-[#171717] border border-[#303030] hover:border-brand/50 text-gray-200 text-[11px] font-medium flex items-center justify-center gap-1.5 disabled:opacity-50"
                      aria-label={`${p.isMutedByHost ? "Unmute" : "Mute"} ${p.displayName}`}
                      title={p.isMutedByHost ? "Allow microphone" : "Mute microphone"}
                    >
                      {loadingAction === `mute_${p.id}` ? <Loader2 className="w-4 h-4 animate-spin" /> : p.isMutedByHost ? <Mic className="w-4 h-4 text-brand" /> : <MicOff className="w-4 h-4" />}
                      <span className="hidden sm:inline">{p.isMutedByHost ? "Unmute" : "Mute"}</span>
                    </button>
                    <button
                      onClick={() => handleScreenShare(p.id, !p.canScreenShare)}
                      disabled={loadingAction === `share_${p.id}`}
                      className="min-h-11 min-w-11 sm:px-3 rounded-xl bg-[#171717] border border-[#303030] hover:border-brand/50 text-gray-200 text-[11px] font-medium flex items-center justify-center gap-1.5 disabled:opacity-50"
                      aria-label={`${p.canScreenShare ? "Disable" : "Allow"} screen sharing for ${p.displayName}`}
                      title={p.canScreenShare ? "Disable screen sharing" : "Allow screen sharing"}
                    >
                      {loadingAction === `share_${p.id}` ? <Loader2 className="w-4 h-4 animate-spin" /> : p.canScreenShare ? <Monitor className="w-4 h-4 text-brand" /> : <MonitorOff className="w-4 h-4" />}
                      <span className="hidden sm:inline">{p.canScreenShare ? "Share on" : "Share off"}</span>
                    </button>
                    <button
                      onClick={() => setConfirmTransferId(confirmTransferId === p.id ? null : p.id)}
                      aria-expanded={confirmTransferId === p.id}
                      disabled={loadingAction === `transfer_${p.id}`}
                      className="px-3 rounded-xl bg-[#171717] border border-[#303030] hover:border-brand/50 text-gray-200 text-[11px] font-medium flex items-center gap-1 transition-colors min-h-[44px]"
                      title="Make Host"
                    >
                      <Crown className="w-3 h-3" /> Make Host
                    </button>
                    <button
                      onClick={() => setConfirmKickId(confirmKickId === p.id ? null : p.id)}
                      aria-expanded={confirmKickId === p.id}
                      disabled={loadingAction === `kick_${p.id}`}
                      className="p-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"
                      title="Remove participant"
                      aria-label={`Remove ${p.displayName} from room`}
                    >
                      <UserMinus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {confirmTransferId === p.id && (
                    <div className="flex w-full flex-wrap items-center gap-2 rounded-xl border border-violet-400/30 bg-violet-500/10 px-3 py-2" role="alert">
                      <span className="text-[11px] text-violet-100">Transfer host privileges to {p.displayName}? You will become a regular participant.</span>
                      <button onClick={() => handleTransfer(p.id)} disabled={loadingAction === `transfer_${p.id}`} className="min-h-11 rounded-lg bg-violet-600 px-3 text-[11px] font-bold text-white disabled:opacity-50">Confirm transfer</button>
                      <button autoFocus onClick={() => setConfirmTransferId(null)} className="min-h-11 rounded-lg bg-[#1a1a1a] px-3 text-[11px] text-gray-200">Cancel</button>
                    </div>
                  )}
                  {confirmKickId === p.id && (
                    <div className="flex w-full flex-wrap items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2" role="alert">
                      <span className="text-[11px] text-rose-100">Remove {p.displayName} from the room?</span>
                      <button onClick={() => handleKick(p.id)} disabled={loadingAction === `kick_${p.id}`} className="min-h-11 rounded-lg bg-rose-600 px-3 text-[11px] font-bold text-white disabled:opacity-50">Confirm remove</button>
                      <button autoFocus onClick={() => setConfirmKickId(null)} className="min-h-11 rounded-lg bg-[#1a1a1a] px-3 text-[11px] text-gray-200">Cancel</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* End Room For Everyone */}
        <div className="p-4 rounded-xl bg-rose-950/20 border border-rose-900/30">
          <div className="flex items-center gap-2 text-rose-400 mb-1">
            <ShieldAlert className="w-4 h-4" />
            <h5 className="text-xs font-bold uppercase tracking-wider">Danger Zone</h5>
          </div>
          <p className="text-xs text-gray-400 mb-3">
            Ending the room closes the session and disconnects all participants.
          </p>

          {showEndConfirm ? (
            <div className="flex items-center gap-2">
              <button
                onClick={handleEndRoom}
                disabled={loadingAction === "end"}
                className="min-h-11 flex-1 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs transition-colors"
              >
                Confirm End Room
              </button>
              <button
                autoFocus
                onClick={() => setShowEndConfirm(false)}
                className="min-h-11 px-3 py-2 rounded-xl bg-[#1a1a1a] text-gray-300 text-xs hover:bg-[#2a2a2a] transition-colors"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              onClick={() => setShowEndConfirm(true)}
              className="min-h-11 w-full py-2 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 border border-rose-600/40 text-rose-300 font-semibold text-xs transition-colors"
            >
              End Room for Everyone
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
