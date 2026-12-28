import { describe, expect, it } from "vitest";
import { createRoomSchema, updateTitleSchema } from "@/lib/validations";

describe("room capacity options", () => {
  it("accepts every capacity the create dialog offers (2-6)", () => {
    for (const capacity of [2, 3, 4, 5, 6]) {
      const result = createRoomSchema.safeParse({
        title: "Movie night",
        capacity,
        hostName: "Host",
      });
      expect(result.success).toBe(true);
    }
  });

  it("rejects capacities outside 2-6", () => {
    for (const capacity of [1, 7]) {
      const result = createRoomSchema.safeParse({
        title: "Movie night",
        capacity,
        hostName: "Host",
      });
      expect(result.success).toBe(false);
    }
  });

  it("title limit is the same 60 chars for create and edit", () => {
    const title = "a".repeat(60);
    expect(
      createRoomSchema.safeParse({ title, capacity: 6, hostName: "Host" }).success,
    ).toBe(true);
    expect(
      updateTitleSchema.safeParse({
        participantId: "p1",
        sessionSecret: "secret",
        title,
      }).success,
    ).toBe(true);
    expect(
      updateTitleSchema.safeParse({
        participantId: "p1",
        sessionSecret: "secret",
        title: "a".repeat(61),
      }).success,
    ).toBe(false);
  });
});
