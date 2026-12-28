import { roomStore } from "@/server/db";
import { mediaQueueStore } from "@/server/db/media-queue-store";
import { deleteMovieIngressBestEffort } from "@/server/livekit";

/**
 * Opportunistic purge of expired rooms/participants/queue rows/rate-limit
 * buckets, triggered from room creation and throttled to once per interval
 * per instance. There is no cron in the free-tier deployment, so without
 * this nothing was ever deleted. Failures are logged, never surfaced to
 * the room creator.
 */
const PURGE_INTERVAL_MS = 10 * 60 * 1000;
let lastPurgeAt = 0;
let purgeInFlight: Promise<void> | null = null;

export async function maybePurgeExpired(now = Date.now()): Promise<void> {
  if (purgeInFlight) return purgeInFlight;
  if (now - lastPurgeAt < PURGE_INTERVAL_MS) return;
  lastPurgeAt = now;
  purgeInFlight = (async () => {
    try {
      const purgedCodes = await roomStore.purgeExpired(new Date(now));
      if (purgedCodes.length > 0) {
        await mediaQueueStore.purgeRooms(purgedCodes);
        // Revoke movie-stream keys of expired rooms too (host leave/
        // transfer/end already revoke; expiry previously left keys live).
        // Bounded batches so one purge cannot fan out unboundedly.
        for (let i = 0; i < purgedCodes.length; i += 5) {
          await Promise.all(
            purgedCodes.slice(i, i + 5).map((code) => deleteMovieIngressBestEffort(code)),
          );
        }
      }
    } catch (err) {
      console.warn("[cleanup] opportunistic purge failed:", err instanceof Error ? err.message : err);
    } finally {
      purgeInFlight = null;
    }
  })();
  return purgeInFlight;
}
