import { roomStore } from "@/server/db";
import { setRoomPasswordSchema } from "@/lib/validations";
import bcrypt from "bcryptjs";
import {
  json, parseJsonBody, rateLimitGuard, resolveRoom,
  authenticateParticipant, validationError, internalError, hostMutationError,
} from "@/server/api-helpers";

const BCRYPT_ROUNDS = 10;

/**
 * POST /api/rooms/[code]/password
 * Body: { participantId, sessionSecret, password? }
 * - password present & non-empty after trim (min 4 chars, enforced by
 *   schema) → set/change password. The trimmed value is hashed, and
 *   verification trims too, so " hunter2 " and "hunter2" are the same.
 * - password absent/empty/null → remove password
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ code: string }> }
) {
  try {
    const limited = await rateLimitGuard(req, "room-mutate");
    if (limited) return limited;
    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = setRoomPasswordSchema.safeParse(parsedBody.body);
    if (!parsed.success) {
      return validationError(
        parsed.error.issues[0]?.message || "Invalid request body",
        parsed.error.flatten(),
      );
    }

    const { code } = await params;
    const resolved = await resolveRoom(code);
    if ("response" in resolved) return resolved.response;
    const { room } = resolved;

    const auth = await authenticateParticipant(room, parsed.data.participantId, parsed.data.sessionSecret, {
      hostOnly: true,
      hostMessage: "Only the host can set a room password",
    });
    if ("response" in auth) return auth.response;

    const trimmed = parsed.data.password?.trim();
    try {
      if (trimmed) {
        const hash = await bcrypt.hash(trimmed, BCRYPT_ROUNDS);
        await roomStore.setRoomPassword(room.id, hash, auth.participant.id);
        return json({ success: true, hasPassword: true });
      }
      await roomStore.setRoomPassword(room.id, null, auth.participant.id);
      return json({ success: true, hasPassword: false });
    } catch (err) {
      const mapped = hostMutationError(err);
      if (mapped) return mapped;
      throw err;
    }
  } catch (error) {
    return internalError("/api/rooms/[code]/password", error, "Failed to update room password");
  }
}

/**
 * DELETE /api/rooms/[code]/password
 * Body: { participantId, sessionSecret }
 * Alias for POST with no password — removes the password.
 */
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ code: string }> }
) {
  try {
    const limited = await rateLimitGuard(req, "room-mutate");
    if (limited) return limited;
    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = setRoomPasswordSchema.safeParse(parsedBody.body);
    if (!parsed.success) return validationError("Invalid request body");

    const { code } = await params;
    const resolved = await resolveRoom(code);
    if ("response" in resolved) return resolved.response;
    const { room } = resolved;

    const auth = await authenticateParticipant(room, parsed.data.participantId, parsed.data.sessionSecret, {
      hostOnly: true,
      hostMessage: "Only the host can remove a room password",
    });
    if ("response" in auth) return auth.response;

    try {
      await roomStore.setRoomPassword(room.id, null, auth.participant.id);
    } catch (err) {
      const mapped = hostMutationError(err);
      if (mapped) return mapped;
      throw err;
    }
    return json({ success: true, hasPassword: false });
  } catch (error) {
    return internalError("/api/rooms/[code]/password DELETE", error, "Failed to remove room password");
  }
}
