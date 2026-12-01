import sharp from "sharp";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getModel } from "../src/models/catalog";
import { BytePlusDriver } from "../src/models/drivers/byteplus";
import { FalDriver, fitSize } from "../src/models/drivers/fal";
import { GeminiDriver } from "../src/models/drivers/gemini";
import { OpenAIDriver, openaiSize } from "../src/models/drivers/openai";
import { OpenRouterDriver } from "../src/models/drivers/openrouter";
import { XaiDriver } from "../src/models/drivers/xai";
import { fitInputs } from "../src/models/inputs";
import { estimateCost, type GenerateRequest, ProviderBlockedError } from "../src/models/types";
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

  it("fal: keeps users' photos out of fal's storage and pins the model", async () => {
    respond((url) => {
      if (url.endsWith("/edit"))
        return {
          request_id: "r1",
          status_url: "https://queue.fal.run/x/requests/r1/status",
          response_url: "https://queue.fal.run/x/requests/r1",
        };
      if (url.endsWith("/status")) return { status: "COMPLETED" };
      return { images: [{ url: `data:image/png;base64,${b64}` }] };
    });
    await new FalDriver().generate(getModel("nano-banana-2.1@fal"), req());
    const headers = calls[0]!.init!.headers as Record<string, string>;
    expect(headers["x-fal-store-io"]).toBe("0");
    expect(headers["x-app-fal-disable-fallback"]).toBe("true");
    expect(JSON.parse(headers["x-fal-object-lifecycle-preference"]!)).toEqual({ expiration_duration_seconds: 3600 });
    const body = JSON.parse(String(calls[0]!.init!.body));
    expect(body.sync_mode).toBe(true);
    expect(body.safety_tolerance).toBe("3");
    // Status and result calls carry the key too.
    expect((calls[1]!.init!.headers as Record<string, string>).authorization).toBe("Key k");
  });

  it("fal: a refusal on the result URL is a block, not an error to retry on the fallback model", async () => {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith("/edit"))
        return Response.json({
          request_id: "r",
          status_url: "https://queue.fal.run/x/requests/r/status",
          response_url: "https://queue.fal.run/x/requests/r",
        });
      if (String(url).endsWith("/status")) return Response.json({ status: "COMPLETED" });
      return Response.json({ detail: [{ type: "content_policy_violation", msg: "flagged", loc: ["body"] }] }, { status: 422 });
    });
    await expect(new FalDriver().generate(getModel("nano-banana-2.1@fal"), req())).rejects.toBeInstanceOf(ProviderBlockedError);
  });

  it("fal: an aborted call cancels the job so a queued request is never run or billed", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith("/edit"))
        return Response.json({
          request_id: "r",
          status_url: "https://queue.fal.run/x/requests/r/status",
          response_url: "https://queue.fal.run/x/requests/r",
          cancel_url: "https://queue.fal.run/x/requests/r/cancel",
        });
      if (String(url).endsWith("/status")) {
        controller.abort(new Error("batch deadline"));
        return Response.json({ status: "IN_QUEUE" });
      }
      return Response.json({});
    });
    await expect(new FalDriver().generate(getModel("nano-banana-2.1@fal"), req({ signal: controller.signal }))).rejects.toThrow();
    const cancel = calls.find((c) => c.url.endsWith("/cancel"));
    expect(cancel?.init?.method).toBe("PUT");
  });

  it("fal: shapes each model's size and fields to its schema", async () => {
    const bodyFor = async (key: string, over: Partial<GenerateRequest> = {}) => {
      calls.length = 0;
      respond((url) =>
        url.endsWith("/status")
          ? { status: "COMPLETED" }
          : url.includes("/requests/")
            ? { images: [{ url: `data:image/png;base64,${b64}` }] }
            : {
                request_id: "r",
                status_url: "https://queue.fal.run/m/requests/r/status",
                response_url: "https://queue.fal.run/m/requests/r",
              },
      );
      await new FalDriver().generate(getModel(key), req(over));
      return JSON.parse(String(calls[0]!.init!.body)) as Record<string, unknown>;
    };
    // GPT Image 2.6: sides in multiples of 16, no seed field, medium quality.
    const gpt = await bodyFor("gpt-image-2.6-flare@fal");
    expect(gpt.image_size).toEqual({ width: 1648, height: 2048 });
    expect(gpt.seed).toBeUndefined();
    expect(gpt.quality).toBe("medium");
    // Kling Image 4.0: no 1K and no 4:5, so it asks for 2K and 3:4; no seed or output_format.
    const kling = await bodyFor("kling-image-4@fal", { size: { aspect: "4:5", resolution: "1K" } });
    expect(kling).toMatchObject({ resolution: "2K", aspect_ratio: "3:4" });
    expect(kling.seed).toBeUndefined();
    expect(kling.output_format).toBeUndefined();
    // FLUX 3 wants lower-case resolutions and has no num_images.
    const flux = await bodyFor("flux-3-image@fal");
    expect(flux.resolution).toBe("2k");
    expect(flux.num_images).toBeUndefined();
    // Seedream's minimum is 921,600 pixels, so a 1K 4:5 request is scaled up.
    const seed1k = (await bodyFor("seedream-5.5@fal", { size: { aspect: "4:5", resolution: "1K" } })).image_size as {
      width: number;
      height: number;
    };
    expect(seed1k.width * seed1k.height).toBeGreaterThanOrEqual(921_600);
    expect(Math.abs(seed1k.width / seed1k.height - 0.8)).toBeLessThan(0.01);
    // MAI 2.7: each side at least 768, at most 4,194,304 pixels, multiples of 16.
    const mai = (await bodyFor("mai-image-2.7@fal")).image_size as { width: number; height: number };
    expect(mai.width % 16).toBe(0);
    expect(mai.width * mai.height).toBeLessThanOrEqual(4_194_304);
  });

  it("fal: fitSize keeps the aspect while meeting limits", () => {
    expect(fitSize(1640, 2048)).toEqual({ width: 1640, height: 2048 });
    expect(fitSize(1640, 2048, { multipleOf: 16 })).toEqual({ width: 1648, height: 2048 });
    const small = fitSize(576, 1024, { minPixels: 655_360, multipleOf: 16 });
    expect(small.width * small.height).toBeGreaterThanOrEqual(655_360);
    const big = fitSize(3280, 4096, { maxPixels: 4_194_304, multipleOf: 16 });
    expect(big.width * big.height).toBeLessThanOrEqual(4_194_304);
    expect(fitSize(816, 1024, { minSide: 768, multipleOf: 16 }).width).toBeGreaterThanOrEqual(768);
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

describe("the images each model is sent", () => {
  const photo = () =>
    sharp({ create: { width: 1536, height: 1152, channels: 3, background: "#777" } })
      .jpeg()
      .toBuffer();
  const request = (references: GenerateRequest["references"], base?: GenerateRequest["base"]) =>
    ({ mode: "reimagine", references, base, prompt: "p", size: { aspect: "4:5", resolution: "2K" }, count: 1 }) as GenerateRequest;

  it("scales the photos down together to fit FLUX.2 [pro]'s 9 MP input cap, and prices each by its size", async () => {
    const data = await photo();
    const ref = { data, mimeType: "image/jpeg" as const, role: "identity" as const };
    const flux2 = getModel("flux-2-pro@fal");
    // 6 photos of 1536 x 1152 are 10.6 MP: over the cap.
    const fitted = await fitInputs(flux2, request(Array(6).fill(ref)));
    expect(fitted.references).toHaveLength(6);
    const total = fitted.references.reduce((s, r) => s + r.width! * r.height!, 0);
    expect(total).toBeLessThanOrEqual(flux2.maxInputPixels!);
    for (const r of fitted.references) expect((await sharp(r.data).metadata()).width).toBe(r.width);
    // Each is now about 1.4 MP, billed as 2 started megapixels at $0.015.
    expect(estimateCost(flux2, fitted)).toBeCloseTo(0.075 + 6 * 2 * 0.015);

    // Three full-size photos (2048 x 1536) sit exactly at the cap, as in the requests already compared: untouched.
    const full = await sharp({ create: { width: 2048, height: 1536, channels: 3, background: "#777" } })
      .jpeg()
      .toBuffer();
    const three = await fitInputs(flux2, request(Array(3).fill({ ...ref, data: full })));
    expect(three.references.every((r) => r.data === full)).toBe(true);

    // A model without a cap gets the same files, untouched.
    const nano = await fitInputs(getModel("nano-banana-2.1@fal"), request(Array(6).fill(ref)));
    expect(nano.references.every((r) => r.data === data)).toBe(true);
  });

  it("sends at most a model's image limit, the picture being refined first", async () => {
    const data = await photo();
    const ref = { data, mimeType: "image/jpeg" as const, role: "identity" as const };
    const base = { data: await sharp(data).png().toBuffer(), mimeType: "image/png" as const, role: "base" as const };
    const five = { ...getModel("nano-banana-2.1@fal"), maxInputImages: 5 };
    const fitted = await fitInputs(five, request(Array(6).fill(ref), base));
    expect(fitted.base?.data).toBe(base.data);
    expect(fitted.references).toHaveLength(4);
  });
});
