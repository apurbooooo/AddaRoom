import { describe, expect, it } from "vitest";
import { removeRoomToast, upsertRoomToast, type RoomToast } from "@/lib/room-toasts";

const toast = (id: string, text: string, key?: string): RoomToast => ({
  id,
  kind: "success",
  text,
  key,
});

describe("upsertRoomToast", () => {
  it("replaces a same-key toast immediately instead of queueing behind it", () => {
    const locked = toast("1", "Room locked.", "host-action");
    const unlocking = toast("2", "Unlocking room…", "host-action");
    const unlocked = toast("3", "Room unlocked.", "host-action");

    const first = upsertRoomToast([locked], unlocking);
    expect(first.next).toEqual([unlocking]);
    expect(first.evicted).toEqual([locked]);

    const second = upsertRoomToast(first.next, unlocked);
    expect(second.next).toEqual([unlocked]);
    expect(second.evicted).toEqual([unlocking]);
  });

  it("keeps unrelated toasts and caps the visible stack, evicting oldest", () => {
    const existing = [
      toast("1", "one", "a"),
      toast("2", "two", "b"),
      toast("3", "three", "c"),
      toast("4", "four", "d"),
    ];
    const { next, evicted } = upsertRoomToast(existing, toast("5", "five", "e"));
    expect(next.map((item) => item.id)).toEqual(["2", "3", "4", "5"]);
    expect(evicted.map((item) => item.id)).toEqual(["1"]);
  });

  it("does not evict keyless toasts by key", () => {
    const keyless = toast("1", "plain");
    const { next, evicted } = upsertRoomToast([keyless], toast("2", "keyed", "host-action"));
    expect(next).toEqual([keyless, toast("2", "keyed", "host-action")]);
    expect(evicted).toEqual([]);
  });
});

describe("removeRoomToast", () => {
  it("removes only the dismissed toast so its node leaves the DOM", () => {
    const keep = toast("1", "keep", "a");
    const drop = toast("2", "drop", "b");
    const { next, evicted } = removeRoomToast([keep, drop], "2");
    expect(next).toEqual([keep]);
    expect(evicted).toEqual([drop]);
  });
});
