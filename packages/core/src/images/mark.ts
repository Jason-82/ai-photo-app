import sharp from "sharp";

/**
 * The small visible "AI" mark, for users who turn it on (off by default).
 * Unlike C2PA metadata it survives screenshots and re-saves. The letters are
 * drawn as shapes, not text: servers like Vercel's have no fonts installed,
 * and text there renders as empty boxes.
 */
export async function addVisibleMark(image: Buffer, _appName?: string): Promise<Buffer> {
  const { width = 1024, height = 1024 } = await sharp(image).metadata();
  const h = Math.max(22, Math.round(Math.min(width, height) * 0.036));
  const { svg, width: w } = visibleMarkSvg(h);
  const margin = Math.round(h * 0.6);
  return sharp(image)
    .composite([{ input: Buffer.from(svg), left: width - w - margin, top: height - h - margin }])
    .jpeg({ quality: 92 })
    .toBuffer();
}

/** The badge: a dark pill with "AI" drawn as strokes (a polyline and two lines), no text or fonts. */
export function visibleMarkSvg(h: number): { svg: string; width: number } {
  const w = Math.round(h * 1.9);
  // "AI" on a 100 x 52 grid, scaled to the badge height.
  const s = h / 52;
  const stroke = (7 * s).toFixed(2);
  const pt = (x: number, y: number) => `${(x * s).toFixed(1)},${(y * s).toFixed(1)}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
      <rect x="0" y="0" width="${w}" height="${h}" rx="${h / 2}" fill="rgba(17,17,17,0.62)"/>
      <g fill="none" stroke="#ffffff" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" transform="translate(${(w - 62 * s) / 2},0)">
        <polyline points="${pt(4, 40)} ${pt(20, 12)} ${pt(36, 40)}"/>
        <line x1="${(10 * s).toFixed(1)}" y1="${(30 * s).toFixed(1)}" x2="${(30 * s).toFixed(1)}" y2="${(30 * s).toFixed(1)}"/>
        <line x1="${(54 * s).toFixed(1)}" y1="${(12 * s).toFixed(1)}" x2="${(54 * s).toFixed(1)}" y2="${(40 * s).toFixed(1)}"/>
      </g>
    </svg>`;
  return { svg, width: w };
}
