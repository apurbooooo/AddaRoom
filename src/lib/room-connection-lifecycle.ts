export interface RoomConnectionClient {
  on(event: string, handler: (...args: any[]) => void): void;
  off(event: string, handler: (...args: any[]) => void): void;
  connect(url: string, token: string): Promise<void>;
  disconnect(): void;
}

export interface RoomConnectionListener {
  event: string;
  handler: (...args: any[]) => void;
}

/**
 * True when a LiveKit disconnect reason means this identity connected
 * elsewhere (another tab/device). LiveKit's DisconnectReason enum value for
 * DUPLICATE_IDENTITY is 2; string forms are accepted defensively.
 */
export function isDuplicateIdentityReason(reason: unknown): boolean {
  if (reason === 2) return true;
  if (typeof reason === "string") return reason.toUpperCase().includes("DUPLICATE");
  if (reason && typeof reason === "object") {
    const name = (reason as { name?: unknown }).name;
    return typeof name === "string" && name.toUpperCase().includes("DUPLICATE");
  }
  return false;
}

export type DisconnectExitKind = "duplicate" | "ended" | "kicked";

/**
 * Map a LiveKit disconnect reason to a clean exit screen, or null for a
 * genuine connection failure. ROOM_DELETED (5) is how everyone — host
 * included — learns the room ended: the end-room API deletes the LiveKit
 * room before responding, so a data-channel "room_ended" broadcast sent
 * afterwards can never arrive. PARTICIPANT_REMOVED (4) is a kick.
 */
export function classifyDisconnectReason(reason: unknown): DisconnectExitKind | null {
  if (isDuplicateIdentityReason(reason)) return "duplicate";
  if (reason === 5) return "ended";
  if (reason === 4) return "kicked";
  const text =
    typeof reason === "string"
      ? reason
      : reason && typeof reason === "object" && typeof (reason as { name?: unknown }).name === "string"
        ? ((reason as { name: string }).name as string)
        : "";
  const upper = text.toUpperCase();
  if (upper.includes("ROOM_DELETED") || upper.includes("ROOM_CLOSED")) return "ended";
  if (upper.includes("PARTICIPANT_REMOVED") || upper.includes("REMOVED")) return "kicked";
  return null;
}

/** Human-readable disconnect reason; never "[object Object]". */
export function describeDisconnectReason(reason: unknown): string {
  if (isDuplicateIdentityReason(reason)) {
    return "This room was opened in another tab or device, so this tab was disconnected.";
  }
  if (typeof reason === "number") {
    const known: Record<number, string> = {
      0: "The connection closed unexpectedly.",
      1: "You disconnected from the room.",
      3: "The media server shut down. Please rejoin.",
      4: "You were removed from the room.",
      5: "The room was ended.",
      6: "The connection state did not match. Please rejoin.",
      7: "Joining the media server failed. Please try again.",
      9: "The connection to the media server closed.",
    };
    return known[reason] ?? "Disconnected from the media server.";
  }
  if (typeof reason === "string" && reason.trim()) return reason;
  if (reason instanceof Error && reason.message) return reason.message;
  return "Disconnected from the media server.";
}

export function createRoomConnectionAttempt(
  client: RoomConnectionClient,
  url: string,
  token: string,
  listeners: RoomConnectionListener[],
  timeoutMs = 20_000,
) {
  let active = true;
  let disconnected = false;
  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let connectionPromise: Promise<void> | undefined;

  listeners.forEach(({ event, handler }) => client.on(event, handler));

  const disconnectOnce = () => {
    if (disconnected) return;
    disconnected = true;
    try {
      client.disconnect();
    } catch {}
  };

  const connect = async () => {
    if (connectionPromise) return connectionPromise;
    connectionPromise = (async () => {
      const rawConnect = client.connect(url, token);
      // Ghost guard: if we already gave up (timeout/cleanup) by the time the
      // underlying connect settles, tear that late connection down so it
      // cannot race a retry under the same identity.
      rawConnect.then(
        () => {
          if (timedOut || !active) {
            disconnected = false;
            disconnectOnce();
          }
        },
        () => {},
      );
      try {
        await Promise.race([
          rawConnect,
          new Promise<never>((_, reject) => {
            timeoutId = setTimeout(() => {
              timedOut = true;
              disconnectOnce();
              reject(new Error(`Connection timed out after ${timeoutMs} milliseconds.`));
            }, timeoutMs);
          }),
        ]);
      } finally {
        if (timeoutId !== undefined) clearTimeout(timeoutId);
      }
    })();

    return connectionPromise;
  };

  const cleanup = () => {
    if (!active) return;
    active = false;
    listeners.forEach(({ event, handler }) => client.off(event, handler));
    disconnectOnce();
  };

  return {
    connect,
    cleanup,
    isActive: () => active,
  };
}
