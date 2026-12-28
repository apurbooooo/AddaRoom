import { describe, expect, it } from "vitest";
import jsQR from "jsqr";
import { generateRoomCode } from "../crypto";
import {
  NEW_ROOM_CODE_PATTERN,
  normalizeRoomCode,
} from "../room-code";
import {
  brandedQrDataUrl,
  brandedQrGeometry,
  BRANDED_QR_MODULE_INSET,
  BRANDED_QR_MODULE_RADIUS,
} from "../branded-qr";

describe("easy room codes", () => {
  it("generates 3 letters - 3 digits with no look-alike characters", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i += 1) {
      const code = generateRoomCode();
      expect(code).toMatch(NEW_ROOM_CODE_PATTERN);
      expect(code).not.toMatch(/[ilo01]/);
      seen.add(code);
    }
    // ~6.2M space: 2000 draws should be essentially all unique.
    expect(seen.size).toBeGreaterThan(1990);
  });

  it("normalizes how people actually type", () => {
    expect(normalizeRoomCode("kap-729")).toBe("kap-729");
    expect(normalizeRoomCode("  KAP-729 ")).toBe("kap-729");
    expect(normalizeRoomCode("kap729")).toBe("kap-729");
    expect(normalizeRoomCode("kap 729")).toBe("kap-729");
    expect(normalizeRoomCode("kap–729")).toBe("kap-729");
  });

  it("keeps legacy 5-5 codes working", () => {
    expect(normalizeRoomCode("zdss3-tc5dj")).toBe("zdss3-tc5dj");
    expect(normalizeRoomCode("ZDSS3-TC5DJ")).toBe("zdss3-tc5dj");
    expect(normalizeRoomCode("zdss3tc5dj")).toBe("zdss3-tc5dj");
  });

  it("rejects malformed codes", () => {
    expect(normalizeRoomCode("kap-72")).toBeNull();
    expect(normalizeRoomCode("kap-7299")).toBeNull();
    expect(normalizeRoomCode("k1p-729")).toBeNull(); // 1 not allowed
    expect(normalizeRoomCode("kop-729")).toBeNull(); // o not allowed
    expect(normalizeRoomCode("kap-720")).toBeNull(); // 0 not allowed
    expect(normalizeRoomCode("../../etc")).toBeNull();
    expect(normalizeRoomCode("")).toBeNull();
  });
});

/** Rasterize the branded QR geometry (logo badge = blank white, the worst
 * case for occlusion) at a given pixel size, like a phone camera would see. */
function rasterize(text: string, px: number): Uint8ClampedArray {
  const { size, modules, margin, total, logoSide } = brandedQrGeometry(text);
  const data = new Uint8ClampedArray(px * px * 4);
  const badgeMin = (total - logoSide) / 2;
  const badgeMax = badgeMin + logoSide;
  const inset = BRANDED_QR_MODULE_INSET;
  const radius = BRANDED_QR_MODULE_RADIUS;
  for (let py = 0; py < px; py += 1) {
    for (let pxx = 0; pxx < px; pxx += 1) {
      const mx = ((pxx + 0.5) / px) * total;
      const my = ((py + 0.5) / px) * total;
      let dark = false;
      if (mx >= badgeMin && mx < badgeMax && my >= badgeMin && my < badgeMax) {
        dark = false; // white logo badge occludes modules beneath
      } else {
        const cx = Math.floor(mx) - margin;
        const cy = Math.floor(my) - margin;
        const finder =
          (cx < 7 && cy < 7) || (cx >= size - 7 && cy < 7) || (cx < 7 && cy >= size - 7);
        if (finder && cx >= 0 && cy >= 0 && cx < size && cy < size) {
          const fx = cx < 7 ? cx : cx - (size - 7);
          const fy = cy < 7 ? cy : cy - (size - 7);
          const ring = Math.max(Math.abs(fx - 3), Math.abs(fy - 3));
          dark = ring === 3 || ring <= 1;
        } else if (cx >= 0 && cy >= 0 && cx < size && cy < size && modules[cy * size + cx]) {
          // Rounded-rect module coverage.
          const lx = mx - margin - cx;
          const ly = my - margin - cy;
          const qx = Math.max(Math.abs(lx - 0.5) - (0.5 - inset - radius), 0);
          const qy = Math.max(Math.abs(ly - 0.5) - (0.5 - inset - radius), 0);
          dark = qx * qx + qy * qy <= radius * radius;
        }
      }
      const i = (py * px + pxx) * 4;
      const v = dark ? 15 : 255;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return data;
}

describe("branded QR", () => {
  const url = "https://adda-room-gtg.vercel.app/join/kap-729";

  it("renders an SVG data URL with the logo badge", () => {
    const dataUrl = brandedQrDataUrl(url);
    expect(dataUrl.startsWith("data:image/svg+xml")).toBe(true);
    expect(decodeURIComponent(dataUrl)).toContain("#a855f7");
  });

  it.each([120, 160, 240, 480])("decodes back to the join URL at %ipx (invite renders 160px)", (px) => {
    const decoded = jsQR(rasterize(url, px), px, px);
    expect(decoded?.data).toBe(url);
  });

  it("decodes a legacy-code join URL too", () => {
    const legacy = "https://adda-room-gtg.vercel.app/join/zdss3-tc5dj";
    const decoded = jsQR(rasterize(legacy, 240), 240, 240);
    expect(decoded?.data).toBe(legacy);
  });
});
