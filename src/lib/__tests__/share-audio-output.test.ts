import { describe, expect, it } from "vitest";
import { attachRampVolume } from "../share-audio-output";

describe("share audio attach fade", () => {
  it("attach volume fades 0 -> 1 over ~300ms, never jumps", () => {
    expect(attachRampVolume(0)).toBe(0);
    expect(attachRampVolume(150)).toBeCloseTo(0.5);
    expect(attachRampVolume(300)).toBe(1);
    expect(attachRampVolume(5000)).toBe(1);
  });
});
