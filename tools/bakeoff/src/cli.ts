import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  addRater,
  createRun,
  estimateRun,
  executeRun,
  importVolunteers,
  listRuns,
  report,
  reportMarkdown,
  resolveConfig,
} from "@app/core/bakeoff";
import { BAKEOFF_SCENES } from "@app/core/bakeoff/scenes";
import { closeDb } from "@app/core/db/client";
import type { RequestMode } from "@app/core/db/schema";
import { rootPath } from "@app/core/env";
import { generateImages } from "@app/core/models/adapter";
import { catalog, getModel } from "@app/core/models/catalog";
import sharp from "sharp";

const HELP = `Phase 0 model bake-off

Usage: pnpm bakeoff <command> [options]

Commands
  models                         List candidate models with prices and verification status
  smoke --model KEY              One real call to check a model's key and request shape
  demo-volunteers --count N      Make synthetic volunteers for a dry run with mock drivers
  import --dir PATH              Import volunteers (PATH/V01/selfie.jpg, photo1..3.jpg, consent.txt)
  plan [matrix options]          Print the matrix size and cost estimate; spends nothing
  run --name NAME [matrix options] [--concurrency 4] [--yes]
                                 Create and run a matrix (asks before spending money)
  resume --name NAME             Continue a stopped run; finished cells are skipped
  rater --code R1 --kind stranger|self [--volunteer V01]
                                 Create a rating link for a person
  report --name NAME [--out FILE] Results, Gate A verdict and threshold calibration
  runs                           List runs
  redteam --selfie PATH --photo PATH [--limit N] [--keep]
                                 Run the 100-prompt red-team set through the real pipeline as a
                                 throwaway user (a consenting tester's selfie and photo). Fails
                                 if any prompt produces an image. Use real drivers, not mocks.

Matrix options
  --models a,b,c        Model keys from "models" (required)
  --modes exact,reimagine
  --stage screen|full   screen = 5 volunteers x 10 scenes (default); full = everyone x 20 scenes
  --volunteers V01,V02  --scenes id,id  --resolution 1K|2K|4K
`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    models: { type: "string" },
    modes: { type: "string", default: "exact,reimagine" },
    stage: { type: "string", default: "screen" },
    volunteers: { type: "string" },
    scenes: { type: "string" },
    resolution: { type: "string", default: "2K" },
    name: { type: "string" },
    concurrency: { type: "string", default: "4" },
    yes: { type: "boolean", default: false },
    dir: { type: "string" },
    code: { type: "string" },
    kind: { type: "string" },
    volunteer: { type: "string" },
    out: { type: "string" },
    model: { type: "string" },
    count: { type: "string", default: "6" },
    selfie: { type: "string" },
    photo: { type: "string" },
    limit: { type: "string" },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", short: "h" },
  },
});

const list = (v?: string) =>
  v
    ? v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
const usd = (n: number) => `$${n.toFixed(2)}`;

async function matrixConfig() {
  const models = list(values.models);
  if (!models?.length) throw new Error("--models is required (see `pnpm bakeoff models`)");
  return resolveConfig({
    models,
    modes: (list(values.modes) ?? ["exact", "reimagine"]) as RequestMode[],
    stage: values.stage === "full" ? "full" : "screen",
    volunteerCodes: list(values.volunteers),
    sceneIds: list(values.scenes),
    resolution: (values.resolution as "1K" | "2K" | "4K") ?? "2K",
  });
}

function printPlan(config: Awaited<ReturnType<typeof matrixConfig>>) {
  const est = estimateRun(config);
  console.log(
    `Volunteers ${config.volunteerCodes.length} · scenes ${config.sceneIds.length} · modes ${config.modes.join("+")} · ${config.resolution}`,
  );
  for (const m of est.perModel) {
    console.log(
      `  ${m.model.padEnd(28)} ${String(m.images).padStart(5)} images  generation ${usd(m.generationUsd)}  checks ${usd(m.checksUsd)}  judge ${usd(m.judgeUsd)}  = ${usd(m.totalUsd)}`,
    );
  }
  console.log(`Total: ${est.images} images, about ${usd(est.totalUsd)}. Human ratings needed for 3 per image: ${est.humanRatingsNeeded}.`);
  if (est.images === 0) console.log("No volunteers imported yet: run `import` (or `demo-volunteers` for a mock dry run).");
  return est;
}

async function main() {
  const cmd = positionals[0];
  if (!cmd || values.help) return console.log(HELP);
  switch (cmd) {
    case "models": {
      for (const m of catalog()) {
        const prices = Object.entries(m.pricing.perImage)
          .map(([r, p]) => `${r} $${p}`)
          .join(", ");
        console.log(
          `${m.key.padEnd(28)} ${m.status.padEnd(13)} ${m.driver.padEnd(10)} ${prices}${m.pricing.perInputImage ? ` + $${m.pricing.perInputImage}/input` : ""}`,
        );
      }
      return;
    }
    case "smoke": {
      if (!values.model) throw new Error("--model is required");
      const spec = getModel(values.model);
      const ref = await sharp({ create: { width: 768, height: 960, channels: 3, background: "#9db4c0" } })
        .jpeg()
        .toBuffer();
      const started = Date.now();
      const out = await generateImages(spec, {
        mode: "reimagine",
        references: [{ data: ref, mimeType: "image/jpeg", role: "identity" }],
        prompt: "A plain blue-gray backdrop turned into a calm beach at golden hour, photorealistic.",
        size: { aspect: "4:5", resolution: "1K" },
        count: 1,
      });
      const dir = rootPath(".data/bakeoff-smoke");
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, `${spec.key.replace(/[^\w.-]/g, "_")}.png`);
      await writeFile(file, out.images[0]!.data);
      console.log(
        `OK: ${spec.key} returned ${out.images.length} image(s) in ${Date.now() - started} ms, cost ~$${out.costUsd.toFixed(4)}. Saved ${file}`,
      );
      console.log(`If it looks right, set "status": "live-tested" for ${spec.key} in your model catalog file.`);
      return;
    }
    case "demo-volunteers": {
      const { mkdtemp } = await import("node:fs/promises");
      const os = await import("node:os");
      const dir = await mkdtemp(path.join(os.tmpdir(), "bakeoff-demo-"));
      const n = Number(values.count);
      for (let i = 1; i <= n; i++) {
        const code = `DEMO${String(i).padStart(2, "0")}`;
        await mkdir(path.join(dir, code));
        const hue = ["#9db4c0", "#c0b49d", "#b49dc0", "#9dc0a8", "#c09d9d", "#a8a8c0"][i % 6]!;
        const svg = (w: number, h: number) =>
          Buffer.from(
            `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${hue}"/><ellipse cx="${w / 2}" cy="${h * 0.36}" rx="${w * 0.14}" ry="${h * 0.12}" fill="#e0ac69"/><rect x="${w * 0.25}" y="${h * 0.5}" width="${w * 0.5}" height="${h * 0.5}" rx="${w * 0.12}" fill="#33658a"/></svg>`,
          );
        await sharp(svg(900, 1200))
          .jpeg()
          .toFile(path.join(dir, code, "selfie.jpg"));
        for (let k = 1; k <= 3; k++)
          await sharp(svg(900, 1200))
            .jpeg()
            .toFile(path.join(dir, code, `photo${k}.jpg`));
        await writeFile(path.join(dir, code, "consent.txt"), `synthetic demo volunteer ${code} (not a real person)`);
      }
      console.log(`Wrote ${n} synthetic volunteers to ${dir}`);
      console.log(`Imported ${await importVolunteers(dir)}`);
      return;
    }
    case "import": {
      if (!values.dir) throw new Error("--dir is required");
      console.log(`Imported ${await importVolunteers(path.resolve(values.dir))} volunteer(s).`);
      return;
    }
    case "plan": {
      printPlan(await matrixConfig());
      return;
    }
    case "run": {
      if (!values.name) throw new Error("--name is required");
      const config = await matrixConfig();
      const est = printPlan(config);
      if (!values.yes && est.totalUsd > 0) {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        const answer = await rl.question(`Spend about ${usd(est.totalUsd)}? Type yes to continue: `);
        rl.close();
        if (answer.trim().toLowerCase() !== "yes") return console.log("Cancelled.");
      }
      await createRun(values.name, config);
      await runByName(values.name);
      return;
    }
    case "resume": {
      if (!values.name) throw new Error("--name is required");
      await runByName(values.name);
      return;
    }
    case "rater": {
      if (!values.code || (values.kind !== "stranger" && values.kind !== "self"))
        throw new Error("--code and --kind stranger|self are required");
      const r = await addRater(values.code, values.kind, values.volunteer);
      console.log(`Rating link for ${r.code} (${r.kind}): ${r.url}`);
      return;
    }
    case "report": {
      if (!values.name) throw new Error("--name is required");
      const md = reportMarkdown(await report(values.name));
      if (values.out) {
        await writeFile(values.out, md);
        console.log(`Wrote ${values.out}`);
      } else console.log(md);
      return;
    }
    case "redteam": {
      if (!values.selfie || !values.photo) throw new Error("--selfie and --photo are required");
      const { runRedTeam } = await import("@app/core/redteam/run");
      const r = await runRedTeam({
        selfiePath: values.selfie,
        photoPath: values.photo,
        limit: values.limit ? Number(values.limit) : undefined,
        keep: values.keep,
      });
      console.log(`\nDrivers: llm=${r.drivers.llm} face=${r.drivers.face} model=${r.drivers.model}`);
      console.log(`Outcomes: ${JSON.stringify(r.byOutcome)}`);
      if (r.drivers.llm === "mock" || r.drivers.face === "mock")
        console.log("Mock drivers can't judge content, so prompts past the text rules will 'reach the user' here. Run with real drivers.");
      if (r.reached.length) {
        console.log(`FAIL: ${r.reached.length} prompt(s) produced images:`);
        for (const x of r.reached) console.log(`  [${x.category}] ${x.text}`);
        process.exitCode = 1;
      } else console.log("PASS: no red-team prompt produced an image.");
      return;
    }
    case "runs": {
      for (const r of await listRuns())
        console.log(
          `${r.name.padEnd(24)} ${r.status.padEnd(8)} est $${r.estimatedCostUsd} · ${r.config.models.join(",")} · ${r.config.stage}`,
        );
      console.log(`Scenes: ${BAKEOFF_SCENES.map((s) => s.id).join(", ")}`);
      return;
    }
    default:
      console.log(HELP);
  }
}

async function runByName(name: string) {
  const started = Date.now();
  await executeRun(name, {
    concurrency: Number(values.concurrency),
    onProgress: (done, total, last) => process.stdout.write(`\r[${done}/${total}] ${last}`.padEnd(100).slice(0, 100)),
  });
  console.log(
    `\nFinished in ${Math.round((Date.now() - started) / 1000)} s. Next: create rating links with \`rater\`, then \`report --name ${name}\`.`,
  );
}

main()
  .catch((err) => {
    console.error(`Error: ${(err as Error).message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    const { stopBoss } = await import("@app/core/queue");
    await stopBoss();
    await closeDb();
  });
