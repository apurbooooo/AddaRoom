import { z } from "zod";
import { roomStore } from "@/server/db";
import {
  mediaQueueStore, StalePlaybackVersionError, QueueFullError,
  InvalidMediaSourceError, type QueueSnapshot,
} from "@/server/db/media-queue-store";
import { mediaQueueAddSchema, mediaQueuePlaybackSchema } from "@/lib/validations";
import { canControlPlayback } from "@/server/db/media-queue-authorization";
import {
  json, apiError, parseJsonBody, rateLimitGuard, resolveRoom,
  authenticateParticipant, validationError, internalError,
} from "@/server/api-helpers";
import type { NextResponse } from "next/server";
import type { ParticipantModel, RoomModel } from "@/types";

type Auth =
  | { room: RoomModel; participant: ParticipantModel }
  | { response: NextResponse };

async function authenticate(code: string, participantId: string, sessionSecret: string): Promise<Auth> {
  const resolved = await resolveRoom(code);
  if ("response" in resolved) return resolved;
  const auth = await authenticateParticipant(resolved.room, participantId, sessionSecret);
  if ("response" in auth) return auth;
  return { room: resolved.room, participant: auth.participant };
}

async function presentSnapshot(snapshot: QueueSnapshot) {
  // One batched owner lookup instead of N+1 getParticipantById calls.
  const owners = await roomStore.getParticipantsByIds(
    snapshot.items.map((item) => item.ownerParticipantId),
  );
  const byId = new Map(owners.map((owner) => [owner.id, owner]));
  const items = snapshot.items.map((item) => {
    const owner = byId.get(item.ownerParticipantId);
    return {
      ...item,
      addedBy: item.ownerParticipantId,
      addedByName: owner?.displayName || item.ownerParticipantId,
      avatar: owner?.avatar || "👋",
    };
  });
  return { ...snapshot, items };
}

export async function GET(req: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const limited = await rateLimitGuard(req, "media-queue-read");
    if (limited) return limited;
    const { code } = await params;
    const participantId = req.headers.get("x-addaroom-participant-id") || "";
    const sessionSecret = req.headers.get("x-addaroom-session-secret") || "";
    if (participantId.length > 64 || sessionSecret.length > 128) {
      return apiError("UNAUTHORIZED", "Invalid or expired session", 401);
    }
    const auth = await authenticate(code, participantId, sessionSecret);
    if ("response" in auth) return auth.response;
    const snapshot = await mediaQueueStore.getSnapshot(auth.room.roomCode);
    return json({ ...(await presentSnapshot(snapshot)), serverTime: Date.now() });
  } catch (error) {
    return internalError("/api/rooms/[code]/media-queue GET", error, "Failed to load media queue");
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const limited = await rateLimitGuard(req, "media-queue-write", "Too many queue commands. Try again shortly.");
    if (limited) return limited;
    const { code } = await params;
    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return parsedBody.response;
    const action = z.object({ action: z.string().max(32) }).passthrough().safeParse(parsedBody.body);
    if (!action.success) return validationError("Missing queue action");

    if (action.data.action === "add") {
      const parsed = mediaQueueAddSchema.safeParse(parsedBody.body);
      if (!parsed.success) {
        return validationError(
          parsed.error.issues[0]?.message || "Invalid media queue item",
          parsed.error.flatten(),
        );
      }
      const auth = await authenticate(code, parsed.data.participantId, parsed.data.sessionSecret);
      if ("response" in auth) return auth.response;
      try {
        const item = await mediaQueueStore.addItem({
          roomCode: auth.room.roomCode,
          sourceType: parsed.data.sourceType,
          sourceUrl: parsed.data.sourceUrl,
          title: parsed.data.title,
          ownerParticipantId: auth.participant.id,
        });
        return json(
          { item, snapshot: await presentSnapshot(await mediaQueueStore.getSnapshot(auth.room.roomCode)) },
          201,
        );
      } catch (error) {
        if (error instanceof InvalidMediaSourceError) {
          return apiError("INVALID_MEDIA_SOURCE", error.message, 400);
        }
        if (error instanceof QueueFullError) {
          return apiError("QUEUE_FULL", error.message, 409);
        }
        throw error;
      }
    }

    const parsed = mediaQueuePlaybackSchema.safeParse(parsedBody.body);
    if (!parsed.success) {
      return validationError(
        parsed.error.issues[0]?.message || "Invalid playback command",
        parsed.error.flatten(),
      );
    }
    const auth = await authenticate(code, parsed.data.participantId, parsed.data.sessionSecret);
    if ("response" in auth) return auth.response;

    const snapshot = await mediaQueueStore.getSnapshot(auth.room.roomCode);
    const currentItem = snapshot.items.find((item) => item.id === snapshot.playback?.currentItemId) ?? null;

    // Playback control: host, or owner of the CURRENT item. Owning another
    // queued item grants nothing (no hijacking playback to your own item).
    if (!canControlPlayback(auth.participant, currentItem?.ownerParticipantId ?? null)) {
      return apiError(
        "FORBIDDEN",
        "Only the host or the owner of the currently playing item can control playback",
        403,
      );
    }

    const requestedItemId = parsed.data.currentItemId ?? currentItem?.id ?? null;
    const requestedItem = snapshot.items.find((item) => item.id === requestedItemId) ?? null;
    if (requestedItemId && !requestedItem) {
      return apiError("QUEUE_ITEM_NOT_FOUND", "Media queue item not found", 404);
    }
    // Non-hosts may only control the current item, not switch items.
    if (
      auth.participant.role !== "host" &&
      requestedItemId !== (currentItem?.id ?? null)
    ) {
      return apiError("FORBIDDEN", "Only the host can switch the playing item", 403);
    }

    const wasPlaying = snapshot.playback?.playbackState === "playing";
    let targetItemId = requestedItemId;
    let playbackState: "playing" | "paused";
    let positionSeconds = parsed.data.positionSeconds;

    switch (parsed.data.action) {
      case "play":
        playbackState = "playing";
        break;
      case "pause":
        playbackState = "paused";
        break;
      case "seek":
        // Seeking preserves the playing/paused state.
        playbackState = wasPlaying ? "playing" : "paused";
        break;
      case "restart":
        playbackState = wasPlaying ? "playing" : "paused";
        positionSeconds = 0;
        break;
      case "ended": {
        // Advance to the next item (preserving playing state); at the end
        // of the queue, stay on the last item, paused.
        const currentIndex = currentItem
          ? snapshot.items.findIndex((item) => item.id === currentItem.id)
          : -1;
        const nextItem = currentIndex >= 0 ? snapshot.items[currentIndex + 1] : undefined;
        if (nextItem) {
          targetItemId = nextItem.id;
          positionSeconds = 0;
          playbackState = wasPlaying ? "playing" : "paused";
        } else {
          targetItemId = currentItem?.id ?? requestedItemId;
          playbackState = "paused";
        }
        break;
      }
    }

    try {
      const playback = await mediaQueueStore.updatePlayback({
        roomCode: auth.room.roomCode,
        participantId: auth.participant.id,
        currentItemId: targetItemId,
        playbackState,
        positionSeconds,
        playbackRate: parsed.data.playbackRate,
        expectedVersion: parsed.data.expectedVersion,
      });
      return json({
        playback,
        snapshot: await presentSnapshot(await mediaQueueStore.getSnapshot(auth.room.roomCode)),
        serverTime: Date.now(),
      });
    } catch (error) {
      if (error instanceof StalePlaybackVersionError) {
        return apiError("STALE_PLAYBACK_VERSION", error.message, 409);
      }
      throw error;
    }
  } catch (error) {
    return internalError("/api/rooms/[code]/media-queue POST", error, "Media queue command failed");
  }
}
