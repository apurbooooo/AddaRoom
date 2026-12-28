import { describe, expect, it } from "vitest";
import { attachRampVolume, LIMITER_RATIO, LIMITER_THRESHOLD_DB } from "../share-audio-output";

describe("share audio blast protection", () => {
  it("limiter settings cap bursts", () => {
    expect(LIMITER_THRESHOLD_DB).toBe(-12);
    expect(LIMITER_RATIO).toBe(20);
  });
  it("attach volume fades 0 -> 1 over ~300ms, never jumps", () => {
    expect(attachRampVolume(0)).toBe(0);
    expect(attachRampVolume(150)).toBeCloseTo(0.5);
    expect(attachRampVolume(300)).toBe(1);
    expect(attachRampVolume(5000)).toBe(1);
  });
});
