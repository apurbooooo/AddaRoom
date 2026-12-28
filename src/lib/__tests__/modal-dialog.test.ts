import { describe, expect, it } from "vitest";
import {
  isTopModal,
  pushModal,
  removeModal,
  shouldUseAutofocus,
} from "@/lib/modal-dialog";

describe("modal stack", () => {
  it("only the most recently opened dialog is on top", () => {
    let stack: string[] = [];
    stack = pushModal(stack, "join-code");
    stack = pushModal(stack, "qr-scanner");
    expect(isTopModal(stack, "qr-scanner")).toBe(true);
    expect(isTopModal(stack, "join-code")).toBe(false);
  });

  it("closing the top dialog hands control back to the one below", () => {
    let stack = pushModal(pushModal([], "join-code"), "qr-scanner");
    stack = removeModal(stack, "qr-scanner");
    expect(isTopModal(stack, "join-code")).toBe(true);
    stack = removeModal(stack, "join-code");
    expect(isTopModal(stack, "join-code")).toBe(false);
  });

  it("pushing the same dialog twice does not duplicate it", () => {
    const stack = pushModal(pushModal([], "invite"), "invite");
    expect(stack).toEqual(["invite"]);
  });

  it("removing an unknown dialog is a no-op", () => {
    expect(removeModal(["invite"], "host")).toEqual(["invite"]);
  });
});

describe("shouldUseAutofocus", () => {
  it("desktop-only autofocus is skipped on coarse pointers", () => {
    expect(shouldUseAutofocus("desktop", true)).toBe(false);
    expect(shouldUseAutofocus("desktop", false)).toBe(true);
  });

  it("plain autofocus applies everywhere; missing attribute never does", () => {
    expect(shouldUseAutofocus("", true)).toBe(true);
    expect(shouldUseAutofocus(null, false)).toBe(false);
  });
});
