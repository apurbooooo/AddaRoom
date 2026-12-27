import { describe, expect, it } from "vitest";
import { computePopoverPosition } from "@/lib/popover-position";

const anchor = { left: 400, right: 448, top: 900, bottom: 948, width: 48 };

describe("computePopoverPosition", () => {
  it("places the popover above the anchor (start aligned)", () => {
    const pos = computePopoverPosition(anchor, 352, 1280, 960);
    expect(pos.left).toBe(400);
    expect(pos.bottom).toBe(960 - 900 + 8);
    expect(pos.width).toBe(352);
    expect(pos.maxHeight).toBe(900 - 8 - 8);
  });

  it("centers on the anchor when align is center", () => {
    const pos = computePopoverPosition(anchor, 200, 1280, 960, { align: "center" });
    expect(pos.left).toBe(400 + 24 - 100);
  });

  it("clamps to the right viewport edge", () => {
    const pos = computePopoverPosition(
      { left: 1200, right: 1248, top: 900, bottom: 948, width: 48 },
      352,
      1280,
      960,
    );
    expect(pos.left).toBe(1280 - 8 - 352);
    expect(pos.left + pos.width).toBeLessThanOrEqual(1280 - 8);
  });

  it("clamps to the left viewport edge", () => {
    const pos = computePopoverPosition(
      { left: 4, right: 52, top: 900, bottom: 948, width: 48 },
      352,
      1280,
      960,
      { align: "center" },
    );
    expect(pos.left).toBe(8);
  });

  it("shrinks width on narrow viewports instead of overflowing", () => {
    const pos = computePopoverPosition(
      { left: 20, right: 68, top: 700, bottom: 748, width: 48 },
      352,
      360,
      800,
    );
    expect(pos.width).toBe(360 - 16);
    expect(pos.left).toBe(8);
  });

  it("caps maxHeight to the space above the anchor so it can scroll internally", () => {
    const pos = computePopoverPosition(
      { left: 100, right: 148, top: 200, bottom: 248, width: 48 },
      352,
      1280,
      960,
    );
    expect(pos.maxHeight).toBe(200 - 16);
    expect(pos.bottom).toBe(960 - 200 + 8);
  });
});
