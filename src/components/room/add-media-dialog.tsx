"use client";

import React, { useEffect, useRef, useState } from "react";
import { X, Youtube, Link, Plus, AlertCircle, Clapperboard } from "lucide-react";
import { useModalDialog } from "@/components/ui/use-modal-dialog";
import { MediaQueueItem } from "@/types";
import { detectMediaSource } from "@/lib/media-source-validation";

interface AddMediaDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onAddItem: (item: Omit<MediaQueueItem, "id">) => Promise<boolean>;
  localParticipantId: string;
  localDisplayName: string;
  /** Host only: opens the ffmpeg movie-file stream dialog. */
  onOpenMovieStream?: () => void;
}

type Tab = "youtube" | "url";

export function AddMediaDialog({
  isOpen,
  onClose,
  onAddItem,
  localParticipantId,
  localDisplayName,
  onOpenMovieStream,
}: AddMediaDialogProps) {
  const [activeTab, setActiveTab] = useState<Tab>("youtube");
  const [youtubeInput, setYoutubeInput] = useState("");
  const [youtubeTitle, setYoutubeTitle] = useState("");
  const [urlInput, setUrlInput] = useState("");
  const [urlTitle, setUrlTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const submittingRef = useRef(false);
  const modal = useModalDialog(isOpen, onClose);

  useEffect(() => {
    if (isOpen) {
      submittingRef.current = false;
      setAdding(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleAdd = async () => {
    if (submittingRef.current) return;
    setError(null);

    // Detect the real source from the pasted link, whichever tab it was
    // pasted into: a YouTube/Spotify/SoundCloud link must never be sent as
    // a direct file (and vice versa). The server re-validates and stores
    // the canonical URL.
    const isYoutubeTab = activeTab === "youtube";
    const input = (isYoutubeTab ? youtubeInput : urlInput).trim();
    const title = (isYoutubeTab ? youtubeTitle : urlTitle).trim();
    if (!input) {
      setError(isYoutubeTab ? "Please enter a YouTube, Spotify, or SoundCloud link." : "Please enter a media URL.");
      return;
    }
    const detected = detectMediaSource(input);
    if (detected.sourceType === null) {
      setError(detected.reason);
      return;
    }
    const defaultTitle =
      detected.sourceType === "youtube"
        ? "YouTube Video"
        : detected.sourceType === "spotify"
          ? "Spotify"
          : detected.sourceType === "soundcloud"
            ? "SoundCloud"
            : input.split("/").pop() || "Video";
    // Stay open with a pending state until the server answers: closing
    // instantly made a slow add look lost and invited duplicate submits.
    submittingRef.current = true;
    setAdding(true);
    const added = await onAddItem({
      type: detected.sourceType === "direct" ? "url" : detected.sourceType,
      title: title || defaultTitle,
      src: detected.canonicalUrl,
      addedBy: localParticipantId,
      addedByName: localDisplayName,
    });
    submittingRef.current = false;
    setAdding(false);
    if (!added) {
      setError("That didn't go through. Check the link and try again.");
      return;
    }
    setYoutubeInput("");
    setYoutubeTitle("");
    setUrlInput("");
    setUrlTitle("");
    onClose();
  };

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: "youtube", label: "YouTube / Music", icon: <Youtube className="w-3.5 h-3.5" /> },
    { id: "url", label: "Video URL", icon: <Link className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center safe-area-dialog bg-black/80 backdrop-blur-sm" {...modal.backdropProps}>
      <div ref={modal.dialogRef} {...modal.dialogProps} aria-label="Add media to queue" className="w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto scrollable-panel bg-[#111111] border border-[#2a2a2a] rounded-2xl shadow-2xl text-white">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-[#2a2a2a]">
          <h3 className="text-base font-bold">Add to Queue</h3>
          <button
            onClick={onClose}
            aria-label="Close add media dialog"
            className="min-w-11 min-h-11 grid place-items-center rounded-lg text-gray-300 hover:text-white hover:bg-[#1a1a1a] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-[#2a2a2a]" role="tablist" aria-label="Media source">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => { setActiveTab(tab.id); setError(null); }}
              className={`flex min-h-11 flex-1 items-center justify-center gap-1.5 py-2.5 text-xs font-semibold transition-colors border-b-2 ${
                activeTab === tab.id
                  ? "border-brand text-brand"
                  : "border-transparent text-gray-400 hover:text-gray-200"
              }`}
            >
              {tab.icon} {tab.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="p-4 space-y-3">
          {error && (
            <div role="alert" className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {activeTab === "youtube" && (
            <>
              <div>
                <label htmlFor="add-media-youtube" className="block text-xs text-gray-300 mb-1.5">YouTube, Spotify, or SoundCloud link</label>
                <input
                  id="add-media-youtube"
                  data-autofocus
                  autoComplete="off"
                  type="text"
                  value={youtubeInput}
                  onChange={(e) => setYoutubeInput(e.target.value)}
                  placeholder="YouTube, open.spotify.com, or soundcloud.com link"
                  className="min-h-11 w-full px-3.5 py-2.5 rounded-xl bg-black border border-[#2a2a2a] text-sm text-white placeholder-gray-400 focus:outline-none focus:border-brand transition-colors"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-300 mb-1.5">Title (optional)</label>
                <input
                  type="text"
                  value={youtubeTitle}
                  onChange={(e) => setYoutubeTitle(e.target.value)}
                  placeholder="YouTube Video"
                  className="min-h-11 w-full px-3.5 py-2.5 rounded-xl bg-black border border-[#2a2a2a] text-sm text-white placeholder-gray-400 focus:outline-none focus:border-brand transition-colors"
                />
              </div>
            </>
          )}

          {activeTab === "url" && (
            <>
              <div>
                <label htmlFor="add-media-url" className="block text-xs text-gray-300 mb-1.5">Video URL</label>
                <input
                  id="add-media-url"
                  autoComplete="off"
                  type="url"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://example.com/video.mp4"
                  className="min-h-11 w-full px-3.5 py-2.5 rounded-xl bg-black border border-[#2a2a2a] text-sm text-white placeholder-gray-400 focus:outline-none focus:border-brand transition-colors"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-300 mb-1.5">Title (optional)</label>
                <input
                  type="text"
                  value={urlTitle}
                  onChange={(e) => setUrlTitle(e.target.value)}
                  placeholder="My Video"
                  className="min-h-11 w-full px-3.5 py-2.5 rounded-xl bg-black border border-[#2a2a2a] text-sm text-white placeholder-gray-400 focus:outline-none focus:border-brand transition-colors"
                />
              </div>
            </>
          )}

          <p className="text-[11px] text-gray-300">
            YouTube links play in sync. Spotify and SoundCloud embeds play per person — everyone presses play in the player. Local files can&apos;t be queued.
          </p>
          {onOpenMovieStream && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenMovieStream();
              }}
              className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-[#1a1a1a] hover:bg-[#222] border border-brand/30 text-brand font-bold text-sm transition-all min-h-[44px]"
            >
              <Clapperboard className="w-4 h-4" /> Stream a movie file (MKV/HEVC)
            </button>
          )}
          <button
            onClick={() => void handleAdd()}
            disabled={adding}
            className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-brand hover:bg-cyan-300 text-black font-bold text-sm shadow-lg shadow-brand/25 transition-all min-h-[44px] disabled:opacity-60 disabled:cursor-wait"
          >
            <Plus className="w-4 h-4" /> {adding ? "Adding…" : "Add to Queue"}
          </button>
        </div>
      </div>
    </div>
  );
}
