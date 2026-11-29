import sharp from "sharp";

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
}

/**
 * The small visible "AI" mark (on by default, per the spec's open decisions).
 * Unlike C2PA metadata it survives screenshots and re-saves.
 */
export async function addVisibleMark(image: Buffer, appName: string): Promise<Buffer> {
  const { width = 1024, height = 1024 } = await sharp(image).metadata();
  const h = Math.max(22, Math.round(Math.min(width, height) * 0.036));
  const font = Math.round(h * 0.52);
  const label = `AI · ${appName}`;
  const w = Math.round(font * 0.62 * label.length + h * 0.9);
  const margin = Math.round(h * 0.6);
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
      <rect x="0" y="0" width="${w}" height="${h}" rx="${h / 2}" fill="rgba(17,17,17,0.62)"/>
      <text x="50%" y="52%" dominant-baseline="middle" text-anchor="middle"
        font-family="Helvetica, Arial, sans-serif" font-size="${font}" font-weight="600" fill="#ffffff">${escapeXml(label)}</text>
    </svg>`,
  );
  return sharp(image)
    .composite([{ input: svg, left: width - w - margin, top: height - h - margin }])
    .jpeg({ quality: 92 })
    .toBuffer();
}
