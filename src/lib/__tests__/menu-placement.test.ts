import { describe, expect, it } from "vitest";
import { placeMenu } from "../menu-placement";

describe("placeMenu", () => {
    it("places above the anchor when there is room", () => {
        const { top } = placeMenu({ top: 400, bottom: 440, centerX: 200 }, 240, 200, 390, 800);
        expect(top).toBe(192);
    });
    it("flips below a message near the top so reactions are not clipped", () => {
        const { top } = placeMenu({ top: 130, bottom: 170, centerX: 200 }, 240, 200, 390, 800);
        expect(top).toBe(178);
        expect(top + 200).toBeLessThanOrEqual(800 - 12);
    });
    it("clamps horizontally and vertically inside the viewport", () => {
        const a = placeMenu({ top: 20, bottom: 60, centerX: 380 }, 240, 200, 390, 500);
        expect(a.left).toBe(390 - 240 - 12);
        expect(a.top).toBeGreaterThanOrEqual(12);
        const b = placeMenu({ top: 470, bottom: 495, centerX: 10 }, 240, 200, 390, 500);
        expect(b.left).toBe(12);
        expect(b.top + 200).toBeLessThanOrEqual(500 - 12);
    });
});
