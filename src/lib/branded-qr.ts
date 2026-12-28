import QRCode from "qrcode";

/**
 * Branded AddaRoom QR: rounded navy modules, violet finder rings and the
 * AddaRoom symbol on a white badge in the center, so it reads as ours at a
 * glance. Error correction level H (~30% damage tolerance) pays for the
 * center badge; decodability at invite size is covered by tests that
 * rasterize this exact geometry and decode it with jsQR.
 */
export const BRANDED_QR_MARGIN = 3; // quiet-zone modules
export const BRANDED_QR_LOGO_FRACTION = 0.23; // badge side / total side
export const BRANDED_QR_MODULE_INSET = 0.06;
export const BRANDED_QR_MODULE_RADIUS = 0.3;

const MODULE_COLOR = "#0f172a";
const FINDER_COLOR = "#5b21b6";

// AddaRoom symbol (public/brand/addaroom-symbol.svg), inlined so the QR is
// a single self-contained image. viewBox 0 0 128 128.
const SYMBOL = `
<defs><linearGradient id="bg" x1="18" y1="18" x2="110" y2="112" gradientUnits="userSpaceOnUse"><stop stop-color="#27DFFF"/><stop offset="1" stop-color="#A855F7"/></linearGradient></defs>
<path d="M34 24h38c13.255 0 24 10.745 24 24v13c0 13.255-10.745 24-24 24H58l-16 14 3-14H34C20.745 85 10 74.255 10 61V48c0-13.255 10.745-24 24-24Z" fill="#0D1220" stroke="#0891b2" stroke-width="5"/>
<path d="M57 45h37c13.255 0 24 10.745 24 24v13c0 13.255-10.745 24-24 24H81l-15 13 3-13H57c-13.255 0-24-10.745-24-24V69c0-13.255 10.745-24 24-24Z" fill="#111827" stroke="url(#bg)" stroke-width="5" opacity=".98"/>
<path d="M52 58h10M52 70h24M52 82h15" stroke="#F1F5F9" stroke-width="5" stroke-linecap="round"/>
<circle cx="96" cy="20" r="7" fill="#A855F7"/>
<path d="M96 10v20M86 20h20" stroke="#ffffff" stroke-width="3" stroke-linecap="round"/>`;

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
    `<rect x="${badgeX}" y="${badgeX}" width="${logoSide}" height="${logoSide}" rx="${logoSide * 0.22}" fill="#ffffff" stroke="#a855f7" stroke-width="0.22"/>`,
    `<g transform="translate(${symbolX} ${symbolX}) scale(${symbolSide / 128})">${SYMBOL}</g>`,
    "</svg>",
  );
  return parts.join("");
}

export function brandedQrDataUrl(text: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(brandedQrSvg(text))}`;
}
