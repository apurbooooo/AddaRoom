"use client";

import React, { useEffect, useState, use } from "react";
import { useRouter } from "next/navigation";
import { RoomView } from "@/components/room-view";
import { getRoomSession, clearRoomSession, saveRoomSession } from "@/lib/session-storage";
import { ClientSession } from "@/types";
import { Loader2 } from "lucide-react";
import { AnimatedBackground } from "@/components/ui/animated-background";

export default function RoomPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const router = useRouter();
  const { code } = use(params);
  const [session, setSession] = useState<ClientSession | null>(null);
  const [livekitToken, setLivekitToken] = useState<string | null>(null);
  const [livekitUrl, setLivekitUrl] = useState<string | null>(null);
  const [roomCreatedAt, setRoomCreatedAt] = useState<string | undefined>();
  const [initialMedia, setInitialMedia] = useState<
    { cameraEnabled: boolean; micEnabled: boolean } | undefined
  >();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const saved = getRoomSession(code);
    if (!saved) {
      router.replace(`/join/${encodeURIComponent(code)}`);
      return;
    }

    // Verify session with backend to get a fresh LiveKit token. The server
    // no longer echoes the session secret; keep the locally stored one.
    const resumeSession = async () => {
      try {
        const res = await fetch(`/api/rooms/${encodeURIComponent(code)}/session`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            participantId: saved.participantId,
            sessionSecret: saved.sessionSecret,
          }),
        });
        const data = await res.json().catch(() => null);
        if (cancelled) return;

        if (!res.ok) {
          const errorCode = data?.code || data?.error;
          if (errorCode === "ROOM_ENDED" || errorCode === "ROOM_EXPIRED") {
            clearRoomSession(code);
            setError(
              errorCode === "ROOM_EXPIRED"
                ? "This Adda has expired."
                : "This Adda has ended.",
            );
            return;
          }
          if (res.status === 401 || res.status === 404 || errorCode === "ROOM_NOT_FOUND") {
            clearRoomSession(code);
            router.replace(`/join/${encodeURIComponent(code)}`);
            return;
          }
          setError("Could not resume your session. Check your connection and retry.");
          return;
        }

        const mediaPrefs = sessionStorage.getItem(`addaroom:join-media:${code}`);
        if (mediaPrefs) {
          try {
            const parsed = JSON.parse(mediaPrefs) as Record<string, unknown>;
            setInitialMedia({
              cameraEnabled: parsed.cameraEnabled === true,
              micEnabled: parsed.micEnabled === true,
            });
          } catch {
            setInitialMedia(undefined);
          }
          sessionStorage.removeItem(`addaroom:join-media:${code}`);
        }

        const serverSession = (data?.session ?? {}) as Partial<ClientSession>;
        const merged: ClientSession = {
          roomId: serverSession.roomId || saved.roomId,
          roomCode: serverSession.roomCode || saved.roomCode,
          participantId: serverSession.participantId || saved.participantId,
          // Keep the local secret; never trust an echoed one.
          sessionSecret: saved.sessionSecret,
          displayName: serverSession.displayName || saved.displayName,
          avatar: serverSession.avatar || saved.avatar,
          role: serverSession.role === "host" || serverSession.role === "member"
            ? serverSession.role
            : saved.role,
          expiresAt: saved.expiresAt,
        };
        saveRoomSession(merged);
        setSession(merged);
        setLivekitToken(typeof data?.livekitToken === "string" ? data.livekitToken : null);
        setLivekitUrl(typeof data?.livekitUrl === "string" ? data.livekitUrl : null);
        if (typeof data?.room?.createdAt === "string") setRoomCreatedAt(data.room.createdAt);
      } catch (err) {
        console.warn("Session resume error:", err);
        if (!cancelled) {
          setError("Could not resume your session. Check your connection and retry.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void resumeSession();
    return () => {
      cancelled = true;
    };
  }, [code, router]);

  if (error) {
    return (
      <AnimatedBackground
        variant="subtle"
        className="min-h-[100dvh] flex flex-col items-center justify-center safe-area-page text-white"
      >
        <div className="flex flex-col items-center gap-4 text-center" role="alert">
          <p className="text-sm font-semibold text-gray-200">{error}</p>
          <div className="flex gap-2">
            <button
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-xl bg-brand text-black text-xs font-bold hover:bg-cyan-300"
            >
              Retry
            </button>
            <button
              onClick={() => router.push("/")}
              className="px-4 py-2 rounded-xl bg-[#1a1a1a] hover:bg-[#2a2a2a] text-gray-300 text-xs font-semibold"
            >
              Back to Home
            </button>
          </div>
        </div>
      </AnimatedBackground>
    );
  }

  if (loading || !session || !livekitToken || !livekitUrl) {
    return (
      <AnimatedBackground
        variant="subtle"
        className="min-h-[100dvh] flex flex-col items-center justify-center safe-area-page text-white"
      >
        <div className="flex flex-col items-center gap-3" role="status">
          <Loader2 className="w-8 h-8 text-brand animate-spin" />
          <p className="text-sm font-semibold text-gray-300">Authenticating room session...</p>
        </div>
      </AnimatedBackground>
    );
  }

  return (
    <RoomView
      roomCode={code}
      initialSession={session}
      livekitToken={livekitToken}
      livekitUrl={livekitUrl}
      initialMedia={initialMedia}
      roomCreatedAt={roomCreatedAt}
    />
  );
}
