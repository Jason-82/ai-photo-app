import sharp from "sharp";
import { drawOtherPersonMarker } from "../src/images/markers";

/** A synthetic portrait: plain background, a "head" and "shoulders". */
export async function portrait(opts: { width?: number; height?: number; hue?: string } = {}): Promise<Buffer> {
  const w = opts.width ?? 900;
  const h = opts.height ?? 1200;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <rect width="${w}" height="${h}" fill="${opts.hue ?? "#9db4c0"}"/>
    <ellipse cx="${w / 2}" cy="${h * 0.36}" rx="${w * 0.14}" ry="${h * 0.12}" fill="#e0ac69"/>
    <circle cx="${w * 0.45}" cy="${h * 0.34}" r="${w * 0.015}" fill="#222"/>
    <circle cx="${w * 0.55}" cy="${h * 0.34}" r="${w * 0.015}" fill="#222"/>
    <rect x="${w * 0.47}" y="${h * 0.41}" width="${w * 0.06}" height="${h * 0.012}" rx="4" fill="#a0522d"/>
    <rect x="${w * 0.25}" y="${h * 0.5}" width="${w * 0.5}" height="${h * 0.5}" rx="${w * 0.12}" fill="#33658a"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
}

export async function someoneElse(): Promise<Buffer> {
  return drawOtherPersonMarker(await portrait({ hue: "#c0b49d" }));
}
