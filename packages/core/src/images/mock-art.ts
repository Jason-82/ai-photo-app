import sharp from "sharp";
import { maskBytes } from "./compose";
import { mulberry32 } from "./markers";

/**
 * Synthetic "scenes" for the mock image model, so the whole pipeline (paste
 * back, labeling, previews, downloads) runs end to end with no API keys.
 */

export type MockSceneInput = {
  width: number;
  height: number;
  gradient: [string, string];
  night: boolean;
  companions: number;
  companionPlacement: "beside" | "around" | "background";
  seed: number;
  label: string;
};

const PALETTE = ["#e07a5f", "#3d405b", "#81b29a", "#f2cc8f", "#6d597a", "#b56576", "#457b9d", "#e9c46a"];

function companionShapes(input: MockSceneInput, rand: () => number): string {
  const { width: w, height: h, companions: n, companionPlacement: placement } = input;
  const shapes: string[] = [];
  for (let i = 0; i < n; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const step = Math.floor(i / 2) + 1;
    const far = placement === "background";
    const spread = placement === "around" ? 0.16 : 0.13;
    const cx = w / 2 + side * step * w * spread + (rand() - 0.5) * w * 0.03;
    const scale = far ? 0.55 : placement === "around" && step > 1 ? 0.85 : 0.95;
    const headR = h * 0.045 * scale;
    const baseY = far ? h * 0.62 : h * 0.98;
    const bodyH = h * 0.36 * scale;
    const bodyW = headR * 3.2;
    const color = PALETTE[Math.floor(rand() * PALETTE.length)]!;
    const skin = ["#f1c27d", "#e0ac69", "#c68642", "#8d5524", "#ffdbac"][Math.floor(rand() * 5)]!;
    shapes.push(
      `<rect x="${cx - bodyW / 2}" y="${baseY - bodyH}" width="${bodyW}" height="${bodyH}" rx="${bodyW / 2.4}" fill="${color}" opacity="0.95"/>`,
      `<circle cx="${cx}" cy="${baseY - bodyH - headR * 0.9}" r="${headR}" fill="${skin}"/>`,
    );
  }
  return shapes.join("");
}

export async function renderMockScene(input: MockSceneInput): Promise<Buffer> {
  const { width: w, height: h, gradient, night } = input;
  const rand = mulberry32(input.seed);
  const sky = night ? "#0b1026" : gradient[0];
  const horizon = night ? gradient[0] : "#ffffff";
  const ground = gradient[1];
  const sunX = w * (0.2 + rand() * 0.6);
  const sunY = h * (0.12 + rand() * 0.15);
  const stars = night
    ? Array.from(
        { length: 60 },
        () => `<circle cx="${rand() * w}" cy="${rand() * h * 0.5}" r="${1 + rand() * 1.8}" fill="#fff" opacity="${0.4 + rand() * 0.6}"/>`,
      ).join("")
    : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="${sky}"/><stop offset="1" stop-color="${horizon}" stop-opacity="0.85"/>
      </linearGradient>
      <linearGradient id="ground" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="${ground}"/><stop offset="1" stop-color="${ground}" stop-opacity="0.7"/>
      </linearGradient>
    </defs>
    <rect width="${w}" height="${h}" fill="url(#sky)"/>
    ${stars}
    <circle cx="${sunX}" cy="${sunY}" r="${Math.min(w, h) * 0.06}" fill="${night ? "#f4f1de" : "#fff3c4"}" opacity="0.9"/>
    <path d="M0 ${h * 0.58} Q ${w * 0.3} ${h * (0.5 + rand() * 0.06)} ${w * 0.55} ${h * 0.6} T ${w} ${h * 0.57} V ${h} H 0 Z" fill="url(#ground)"/>
    ${companionShapes(input, rand)}
    <text x="${w * 0.02}" y="${h * 0.975}" font-family="Helvetica, Arial, sans-serif" font-size="${Math.round(h * 0.018)}" fill="#ffffff" opacity="0.75">${input.label}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** Reimagine mode: drop a soft-edged crop of the reference photo in as the subject. */
export async function overlaySubjectFromReference(scene: Buffer, reference: Buffer): Promise<Buffer> {
  const { width = 1024, height = 1024 } = await sharp(scene).metadata();
  const subjectH = Math.round(height * 0.6);
  const subjectW = Math.round(subjectH * 0.72);
  const crop = await sharp(reference).resize(subjectW, subjectH, { fit: "cover", position: "attention" }).png().toBuffer();
  const mask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${subjectW}" height="${subjectH}"><defs><radialGradient id="g" cx="0.5" cy="0.45" r="0.6"><stop offset="0.72" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><ellipse cx="${subjectW / 2}" cy="${subjectH / 2}" rx="${subjectW / 2}" ry="${subjectH / 2}" fill="url(#g)"/></svg>`,
  );
  const shaped = await sharp(crop)
    .composite([{ input: mask, blend: "dest-in" }])
    .png()
    .toBuffer();
  return sharp(scene)
    .composite([{ input: shaped, left: Math.round((width - subjectW) / 2), top: height - subjectH }])
    .png()
    .toBuffer();
}

/** Exact mode: keep the base canvas wherever the mask is black (the person). */
export async function keepMaskedPerson(scene: Buffer, base: Buffer, maskWhiteEditable: Buffer): Promise<Buffer> {
  const { width = 1024, height = 1024 } = await sharp(scene).metadata();
  const editable = await maskBytes(maskWhiteEditable, width, height);
  const rgb = await sharp(base).resize(width, height, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = rgb[i * 3]!;
    rgba[i * 4 + 1] = rgb[i * 3 + 1]!;
    rgba[i * 4 + 2] = rgb[i * 3 + 2]!;
    rgba[i * 4 + 3] = 255 - (editable[i] ?? 255);
  }
  const person = await sharp(rgba, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
  return sharp(scene)
    .composite([{ input: person }])
    .png()
    .toBuffer();
}
