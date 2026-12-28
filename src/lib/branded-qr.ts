import QRCode from "qrcode";

/**
 * Branded AddaRoom QR: rounded teal modules, teal finder rings and the
 * AddaRoom icon mark on a white badge in the center, so it reads as ours at a
 * glance. Error correction level H (~30% damage tolerance) pays for the
 * center badge; decodability at invite size is covered by tests that
 * rasterize this exact geometry and decode it with jsQR.
 */
export const BRANDED_QR_MARGIN = 3; // quiet-zone modules
export const BRANDED_QR_LOGO_FRACTION = 0.23; // badge side / total side
export const BRANDED_QR_MODULE_INSET = 0.06;
export const BRANDED_QR_MODULE_RADIUS = 0.3;

const MODULE_COLOR = "#143D44";
const FINDER_COLOR = "#143D44";

// AddaRoom icon mark (public/logos/addaroom_icon_mark.svg), inlined so the
// QR is a single self-contained image. viewBox 0 0 240 240.
const SYMBOL = `
<path d="M 38 206 L 38 112 A 82 82 0 0 1 202 112 L 202 206 L 166 206 L 166 112 A 46 46 0 0 0 74 112 L 74 206 Z" fill="#E05A47"/>
<path d="M 88 206 L 88 112 A 32 32 0 0 1 152 112 L 152 184 L 88 206 Z" fill="#143D44"/>
<path d="M 103 116 C 103 108 109 102 117 102 L 125 102 C 133 102 139 108 139 116 L 139 124 C 139 132 133 138 125 138 L 116 138 L 106 147 L 108 136 C 105 133 103 129 103 124 Z" fill="#F6F4EF"/>`;

export interface BrandedQrGeometry {
  /** Modules per side, excluding quiet zone. */
  size: number;
  /** Row-major dark-module flags, size x size. */
  modules: Uint8Array;
  margin: number;
  /** Total side in module units including quiet zone. */
  total: number;
  /** Center badge side in module units. */
  logoSide: number;
}

export function brandedQrGeometry(text: string): BrandedQrGeometry {
  const qr = QRCode.create(text, { errorCorrectionLevel: "H" });
  const size = qr.modules.size;
  const total = size + BRANDED_QR_MARGIN * 2;
  return {
    size,
    modules: qr.modules.data as Uint8Array,
    margin: BRANDED_QR_MARGIN,
    total,
    logoSide: total * BRANDED_QR_LOGO_FRACTION,
  };
}

function isFinderModule(x: number, y: number, size: number): boolean {
  return (
    (x < 7 && y < 7) ||
    (x >= size - 7 && y < 7) ||
    (x < 7 && y >= size - 7)
  );
}

function finderSvg(x: number, y: number): string {
  return (
    `<rect x="${x}" y="${y}" width="7" height="7" rx="1.8" fill="${FINDER_COLOR}"/>` +
    `<rect x="${x + 1}" y="${y + 1}" width="5" height="5" rx="1.3" fill="#ffffff"/>` +
    `<rect x="${x + 2}" y="${y + 2}" width="3" height="3" rx="0.9" fill="${MODULE_COLOR}"/>`
  );
}

export function brandedQrSvg(text: string): string {
  const { size, modules, margin, total, logoSide } = brandedQrGeometry(text);
  const inset = BRANDED_QR_MODULE_INSET;
  const side = 1 - inset * 2;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}">`,
    `<rect width="${total}" height="${total}" fill="#ffffff"/>`,
  ];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!modules[y * size + x] || isFinderModule(x, y, size)) continue;
      parts.push(
        `<rect x="${x + margin + inset}" y="${y + margin + inset}" width="${side}" height="${side}" rx="${BRANDED_QR_MODULE_RADIUS}" fill="${MODULE_COLOR}"/>`,
      );
    }
  }
  parts.push(finderSvg(margin, margin));
  parts.push(finderSvg(margin + size - 7, margin));
  parts.push(finderSvg(margin, margin + size - 7));

  const badgeX = (total - logoSide) / 2;
  const symbolSide = logoSide * 0.82;
  const symbolX = (total - symbolSide) / 2;
  parts.push(
    `<rect x="${badgeX}" y="${badgeX}" width="${logoSide}" height="${logoSide}" rx="${logoSide * 0.22}" fill="#ffffff" stroke="#E05A47" stroke-width="0.22"/>`,
    `<g transform="translate(${symbolX} ${symbolX}) scale(${symbolSide / 240})">${SYMBOL}</g>`,
    "</svg>",
  );
  return parts.join("");
}

export function brandedQrDataUrl(text: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(brandedQrSvg(text))}`;
}
