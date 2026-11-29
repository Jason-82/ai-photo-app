import sharp from "sharp";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getModel } from "../src/models/catalog";
import { BytePlusDriver } from "../src/models/drivers/byteplus";
import { FalDriver } from "../src/models/drivers/fal";
import { GeminiDriver } from "../src/models/drivers/gemini";
import { OpenAIDriver, openaiSize } from "../src/models/drivers/openai";
import { OpenRouterDriver } from "../src/models/drivers/openrouter";
import { XaiDriver } from "../src/models/drivers/xai";
import type { GenerateRequest } from "../src/models/types";
import { setEnv } from "./helpers";

let png: Buffer;
let b64: string;
const calls: { url: string; init?: RequestInit }[] = [];

function respond(handler: (url: string, init?: RequestInit) => unknown) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const body = handler(String(url), init);
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
}

function req(over: Partial<GenerateRequest> = {}): GenerateRequest {
  return {
    mode: "reimagine",
    references: [{ data: png, mimeType: "image/png", role: "identity" }],
    prompt: "Scene: a beach",
    size: { aspect: "4:5", resolution: "2K" },
    count: 1,
    seed: 7,
    ...over,
  };
}

beforeAll(async () => {
  png = await sharp({ create: { width: 64, height: 80, channels: 3, background: "#4488cc" } })
    .png()
    .toBuffer();
  b64 = png.toString("base64");
  setEnv({ FAL_KEY: "k", OPENROUTER_API_KEY: "k", GEMINI_API_KEY: "k", OPENAI_API_KEY: "k", BYTEPLUS_API_KEY: "k", XAI_API_KEY: "k" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  calls.length = 0;
});

describe("provider drivers send the documented request shapes", () => {
  it("fal: submits, polls the returned status URL, fetches the returned result URL", async () => {
    respond((url) => {
      if (url === "https://queue.fal.run/google/nano-banana-2.1/edit")
        return {
          request_id: "r1",
          status_url: "https://queue.fal.run/google/nano-banana-2.1/requests/r1/status",
          response_url: "https://queue.fal.run/google/nano-banana-2.1/requests/r1",
        };
      if (url.endsWith("/status")) return { status: "COMPLETED" };
      return { images: [{ url: `data:image/png;base64,${b64}` }] };
    });
    const out = await new FalDriver().generate(getModel("nano-banana-2.1@fal"), req());
    expect(out.images).toHaveLength(1);
    const body = JSON.parse(String(calls[0]!.init!.body));
    expect(body).toMatchObject({ prompt: "Scene: a beach", num_images: 1, resolution: "2K", aspect_ratio: "4:5" });
    expect(body.image_urls[0]).toMatch(/^data:image\/png;base64,/);
    expect(calls[0]!.init!.headers).toMatchObject({ authorization: "Key k" });
  });

  it("fal: Seedream uses image_size {width,height}", async () => {
    respond((url) =>
      url.includes("/status")
        ? { status: "COMPLETED" }
        : url.startsWith("https://queue.fal.run/bytedance/seedream/v5.5/edit") && !url.includes("requests")
          ? {
              request_id: "r",
              status_url: "https://queue.fal.run/bytedance/seedream/requests/r/status",
              response_url: "https://queue.fal.run/bytedance/seedream/requests/r",
            }
          : { images: [{ url: `data:image/png;base64,${b64}` }] },
    );
    await new FalDriver().generate(getModel("seedream-5.5@fal"), req());
    const body = JSON.parse(String(calls[0]!.init!.body));
    expect(body.image_size).toEqual({ width: 1640, height: 2048 });
    expect(body.resolution).toBeUndefined();
  });

  it("OpenRouter: FLUX 3 uses /api/v1/images with input_references", async () => {
    respond(() => ({ data: [{ b64_json: b64 }], usage: { cost: 0.1 } }));
    const out = await new OpenRouterDriver().generate(getModel("flux-3-image@openrouter"), req());
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/images");
    const body = JSON.parse(String(calls[0]!.init!.body));
    expect(body).toMatchObject({ model: "black-forest-labs/flux-3-image", resolution: "2K", aspect_ratio: "4:5", n: 1 });
    expect(body.input_references[0].type).toBe("image_url");
    expect(out.costUsd).toBe(0.1);
  });

  it("Gemini: v1 generateContent with inline_data and imageConfig", async () => {
    respond(() => ({ candidates: [{ content: { parts: [{ text: "ok" }, { inlineData: { mimeType: "image/png", data: b64 } }] } }] }));
    const out = await new GeminiDriver().generate(getModel("nano-banana-2.1"), req());
    expect(calls[0]!.url).toBe("https://generativelanguage.googleapis.com/v1/models/gemini-nano-banana-2.1:generateContent");
    const body = JSON.parse(String(calls[0]!.init!.body));
    expect(body.generationConfig.imageConfig).toEqual({ aspectRatio: "4:5", imageSize: "2K" });
    expect(body.contents[0].parts[0].inline_data.mime_type).toBe("image/png");
    expect(out.images[0]!.data.equals(png)).toBe(true);
  });

  it("Gemini: a safety finish reason is reported as a provider block", async () => {
    respond(() => ({ candidates: [{ finishReason: "IMAGE_SAFETY", content: { parts: [] } }] }));
    await expect(new GeminiDriver().generate(getModel("nano-banana-2.1"), req())).rejects.toThrow(/blocked/i);
  });

  it("OpenAI: multipart edits with an exact custom size and token-based cost", async () => {
    respond(() => ({
      data: [{ b64_json: b64 }],
      usage: { input_tokens: 1000, output_tokens: 1449, input_tokens_details: { text_tokens: 200, image_tokens: 800 } },
    }));
    const out = await new OpenAIDriver().generate(getModel("gpt-image-2.6-sunburst"), req({ size: { aspect: "4:5", resolution: "1K" } }));
    const form = calls[0]!.init!.body as FormData;
    expect(form.get("model")).toBe("gpt-image-2.6-sunburst");
    expect(form.get("size")).toBe(openaiSize(req({ size: { aspect: "4:5", resolution: "1K" } })));
    expect(form.get("input_fidelity")).toBeNull();
    expect(form.getAll("image[]")).toHaveLength(1);
    expect(out.costUsd).toBeCloseTo(800 * 8e-6 + 200 * 5e-6 + 1449 * 30e-6, 6);
  });

  it("OpenAI custom sizes stay within the documented limits", () => {
    for (const aspect of ["4:5", "9:16", "1:1", "3:2"] as const) {
      for (const resolution of ["1K", "2K", "4K"] as const) {
        const [w, h] = openaiSize(req({ size: { aspect, resolution } }))
          .split("x")
          .map(Number) as [number, number];
        expect(w % 16).toBe(0);
        expect(h % 16).toBe(0);
        expect(Math.max(w, h)).toBeLessThanOrEqual(3840);
        expect(w * h).toBeGreaterThanOrEqual(655_360);
        expect(w * h).toBeLessThanOrEqual(8_294_400);
      }
    }
  });

  it("BytePlus Seedream: explicit WxH, watermark off, b64 response", async () => {
    respond(() => ({ data: [{ b64_json: b64 }] }));
    await new BytePlusDriver().generate(getModel("seedream-5.5"), req());
    expect(calls[0]!.url).toBe("https://ark.ap-southeast.bytepluses.com/api/v3/images/generations");
    const body = JSON.parse(String(calls[0]!.init!.body));
    expect(body.model).toBe("dola-seedream-5-5-261028");
    expect(body.watermark).toBe(false);
    expect(body.size).toMatch(/^\d+x\d+$/);
    const [w, h] = body.size.split("x").map(Number);
    expect(w * h).toBeGreaterThanOrEqual(921_600);
    expect(w * h).toBeLessThanOrEqual(8_294_400);
  });

  it("xAI Grok: edits with images[] and a supported aspect ratio", async () => {
    respond(() => ({ data: [{ b64_json: b64 }] }));
    await new XaiDriver().generate(getModel("grok-imagine-image-2.0"), req());
    expect(calls[0]!.url).toBe("https://api.x.ai/v1/images/edits");
    const body = JSON.parse(String(calls[0]!.init!.body));
    expect(body).toMatchObject({ model: "grok-imagine-image-2.0", aspect_ratio: "3:4", resolution: "2k", n: 1 });
    expect(body.prompt).toContain("<IMAGE_0>");
  });
});
