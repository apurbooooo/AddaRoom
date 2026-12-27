import { describe, expect, it } from "vitest";
import { isBlockedInspectShortcut } from "@/lib/interaction-guard";

describe("isBlockedInspectShortcut", () => {
  it("blocks F12 and devtools/source shortcuts", () => {
    expect(isBlockedInspectShortcut({ key: "F12" })).toBe(true);
    expect(isBlockedInspectShortcut({ key: "I", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(isBlockedInspectShortcut({ key: "j", metaKey: true, shiftKey: true })).toBe(true);
    expect(isBlockedInspectShortcut({ key: "C", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(isBlockedInspectShortcut({ key: "u", ctrlKey: true })).toBe(true);
    expect(isBlockedInspectShortcut({ key: "U", metaKey: true })).toBe(true);
  });
  it("allows normal typing and editing shortcuts", () => {
    expect(isBlockedInspectShortcut({ key: "i" })).toBe(false);
    expect(isBlockedInspectShortcut({ key: "c", ctrlKey: true })).toBe(false);
    expect(isBlockedInspectShortcut({ key: "v", ctrlKey: true })).toBe(false);
    expect(isBlockedInspectShortcut({ key: "u", shiftKey: true })).toBe(false);
    expect(isBlockedInspectShortcut({ key: "Enter" })).toBe(false);
  });
});
