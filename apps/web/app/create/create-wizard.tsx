"use client";

import {
  EXPRESSIONS,
  type Expression,
  FRAMINGS,
  type Framing,
  grainByDefault,
  MAX_COMPANION_DESCRIPTION,
  PHOTO_STYLES,
  type PhotoStyle,
} from "@app/core/content/photo-options";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, ButtonLink, Card, cx, Label, Notice, PresetSwatch, Select, Spinner, Textarea } from "@/components/ui";
import { api, ClientApiError, downscaleForUpload, readJson } from "@/lib/client";

type Upload = { id: string; cutoutStatus: "pending" | "ready" | "failed"; otherFaces: number; url: string };
type Preset = { id: string; name: string; description: string; gradient: string[]; tags: string[] };
type Options = {
  ages: string[];
  genders: string[];
  backgrounds: string[];
  moods: string[];
  outfits: { value: string; label: string }[];
  maxCompanions: number;
};
type Companions = {
  count: number;
  ages: string;
  genders: string;
  backgrounds: string;
  mood: string;
  placement: "beside" | "around" | "background";
  /** Optional words for who the companions are. */
  description: string;
};
type Draft = {
  selected: string[];
  presetId: string | null;
  userText: string;
  companionsOn: boolean;
  companions: Companions;
  mode: "exact" | "reimagine";
  outfit: string;
  aspect: "4:5" | "9:16" | "1:1" | "3:2";
  style: PhotoStyle;
  framing: Framing;
  expression: Expression;
  grain: boolean;
};

const STEPS = ["Photos", "Scene", "Companions", "Options", "Generate"];
const ASPECTS: { value: Draft["aspect"]; label: string; w: number; h: number }[] = [
  { value: "4:5", label: "Portrait 4:5", w: 4, h: 5 },
  { value: "9:16", label: "Story 9:16", w: 9, h: 16 },
  { value: "1:1", label: "Square 1:1", w: 1, h: 1 },
  { value: "3:2", label: "Landscape 3:2", w: 3, h: 2 },
];
const DRAFT_KEY = "create-draft-v1";

function defaultDraft(initialPreset: string | null): Draft {
  return {
    selected: [],
    presetId: initialPreset,
    userText: "",
    companionsOn: false,
    companions: {
      count: 2,
      ages: "20s to 30s",
      genders: "natural mix",
      backgrounds: "natural mix",
      mood: "smiling",
      placement: "beside",
      description: "",
    },
    mode: "exact",
    outfit: "keep",
    aspect: "4:5",
    style: "auto",
    framing: "mix",
    expression: "mix",
    grain: grainByDefault("auto"),
  };
}

function Chip({
  active,
  disabled,
  onClick,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-pressed={active}
      className={cx(
        "rounded-full border px-3.5 py-1.5 text-sm transition disabled:opacity-40",
        active ? "border-accent bg-accent-soft text-accent" : "border-line bg-card hover:bg-bg",
      )}
    >
      {children}
    </button>
  );
}

/** Admins only, when COMPARE_MODELS is set: each compared model and how many pictures it makes. */
type ComparePlan = { key: string; label: string; pictures: number }[];

function CompareNote({ plan }: { plan: ComparePlan }) {
  const even = plan.every((m) => m.pictures === plan[0]!.pictures);
  const names = plan.map((m) => (even ? m.label : `${m.label} (${m.pictures})`));
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return (
    <p className="rounded-xl bg-accent-soft px-3 py-2 text-sm text-accent">
      <span className="font-semibold">Admins only:</span>{" "}
      {plan.length === 1
        ? `your pictures use ${list} (set by COMPARE_MODELS).`
        : `this compares ${plan.length} models${even ? `, ${plan[0]!.pictures} pictures each` : ""}: ${list}. There's nothing to pick; under each photo you'll see which model made it and its face score.`}
    </p>
  );
}

export function CreateWizard(props: {
  credits: number;
  cost: number;
  initialPreset: string | null;
  presets: Preset[];
  uploads: Upload[];
  /** How many photos one request can use (MAX_PHOTOS_PER_REQUEST). */
  maxPhotos: number;
  /** Pictures made per request, and how many of the best are shown. */
  versions: { made: number; shown: number };
  options: Options;
  compare?: ComparePlan | null;
}) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [uploads, setUploads] = useState<Upload[]>(props.uploads);
  // Up to maxPhotos of the user's photos start selected: more references keep their face closer to the real one.
  const [draft, setDraft] = useState<Draft>(() => ({
    ...defaultDraft(props.initialPreset),
    selected: props.uploads.slice(0, props.maxPhotos).map((u) => u.id),
  }));
  const [uploading, setUploading] = useState(0);
  const [messages, setMessages] = useState<{ tone: "danger" | "ok"; text: string }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Restore an unsent draft (per-tab convenience only).
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(DRAFT_KEY);
      if (saved) {
        const d = JSON.parse(saved) as Draft;
        const kept = d.selected.filter((id) => props.uploads.some((u) => u.id === id)).slice(0, props.maxPhotos);
        setDraft((cur) => ({
          ...cur,
          ...d,
          presetId: props.initialPreset ?? d.presetId,
          selected: kept.length ? kept : cur.selected,
        }));
      }
    } catch {}
  }, [props.initialPreset, props.uploads, props.maxPhotos]);
  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {}
  }, [draft]);

  const update = useCallback((patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch })), []);

  // Watch background cutouts so "Keep me exact" availability is accurate.
  const pending = uploads.some((u) => u.cutoutStatus === "pending");
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(async () => {
      try {
        const res = await api<{ uploads: Upload[] }>("/api/uploads");
        setUploads(res.uploads);
      } catch {}
    }, 2000);
    return () => clearInterval(t);
  }, [pending]);

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    setMessages([]);
    for (const file of Array.from(files).slice(0, props.maxPhotos)) {
      setUploading((n) => n + 1);
      try {
        const form = new FormData();
        form.set("file", await downscaleForUpload(file), file.name.replace(/\.\w+$/, ".jpg"));
        const res = await fetch("/api/uploads", { method: "POST", body: form });
        const data = await readJson<{ accepted?: boolean; upload: Upload; message?: string; error?: { message?: string } }>(res);
        if (res.ok && data.accepted) {
          setUploads((u) => [data.upload, ...u]);
          // A new photo is selected first; the oldest selection makes room when the most are already picked.
          setDraft((d) => ({
            ...d,
            selected: [data.upload.id, ...d.selected.filter((s) => s !== data.upload.id)].slice(0, props.maxPhotos),
          }));
          setMessages((m) => [
            ...m,
            {
              tone: "ok",
              text: `${file.name}: matched your selfie.${data.upload.otherFaces ? ` We blurred ${data.upload.otherFaces} other ${data.upload.otherFaces === 1 ? "person" : "people"}.` : ""}`,
            },
          ]);
        } else {
          setMessages((m) => [...m, { tone: "danger", text: `${file.name}: ${data.message ?? data.error?.message ?? "Upload failed."}` }]);
        }
      } catch (err) {
        const text = err instanceof ClientApiError ? err.message : "upload failed. Check your connection.";
        setMessages((m) => [...m, { tone: "danger", text: `${file.name}: ${text}` }]);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  async function removeUpload(id: string) {
    await api(`/api/uploads/${id}`, { method: "DELETE" });
    setUploads((u) => u.filter((x) => x.id !== id));
    setDraft((d) => ({ ...d, selected: d.selected.filter((s) => s !== id) }));
  }

  const selectedUploads = uploads.filter((u) => draft.selected.includes(u.id));
  const exactAvailable = selectedUploads.some((u) => u.cutoutStatus !== "failed");
  const preset = props.presets.find((p) => p.id === draft.presetId);
  const canNext = [
    draft.selected.length > 0,
    Boolean(draft.presetId || draft.userText.trim()),
    true,
    draft.mode === "reimagine" || exactAvailable,
    true,
  ][step];
  const companions = useMemo(() => {
    const { description, ...rest } = draft.companions;
    if (!draft.companionsOn) return { ...rest, count: 0 };
    return { ...rest, description: description?.trim() || undefined };
  }, [draft.companionsOn, draft.companions]);

  async function generate() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await api<{ id: string }>("/api/requests", {
        body: {
          uploadIds: draft.selected,
          presetId: draft.presetId,
          userText: draft.userText.trim() || null,
          mode: draft.mode,
          companions,
          outfit: draft.mode === "exact" ? "keep" : draft.outfit,
          aspect: draft.aspect,
          style: draft.style,
          framing: draft.framing,
          expression: draft.expression,
          grain: draft.grain,
        },
      });
      try {
        sessionStorage.removeItem(DRAFT_KEY);
      } catch {}
      router.push(`/requests/${res.id}`);
    } catch (e) {
      setError((e as Error).message);
      setSubmitting(false);
    }
  }

  return (
    <div>
      <ol className="mb-5 flex gap-1.5 text-[11px] sm:text-xs" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s} className="flex-1">
            <button type="button" disabled={i > step} onClick={() => setStep(i)} className="w-full text-left disabled:cursor-default">
              <div className={cx("h-1.5 rounded-full", i <= step ? "bg-accent" : "bg-line")} />
              <div className={cx("mt-1.5 truncate", i === step ? "font-medium" : "text-muted")}>{s}</div>
            </button>
          </li>
        ))}
      </ol>

      {step === 0 && (
        <section aria-labelledby="photos-h" className="space-y-4">
          <div>
            <h1 id="photos-h" className="text-xl font-semibold">
              Your photos
            </h1>
            <p className="text-[15px] text-muted">
              Pick 1 to {props.maxPhotos} photos of you. More photos, from different angles, keep your face closer. Each one is checked
              against your selfie.
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {uploads.map((u) => {
              const on = draft.selected.includes(u.id);
              return (
                <div key={u.id} className="relative">
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      update({
                        selected: on
                          ? draft.selected.filter((s) => s !== u.id)
                          : draft.selected.length < props.maxPhotos
                            ? [...draft.selected, u.id]
                            : draft.selected,
                      })
                    }
                    className={cx(
                      "block aspect-[3/4] w-full overflow-hidden rounded-xl border-2",
                      on ? "border-accent" : "border-transparent",
                    )}
                  >
                    {/* biome-ignore lint/performance/noImgElement: signed private URLs */}
                    <img src={u.url} alt="" className="size-full object-cover" />
                  </button>
                  {on ? (
                    <span className="absolute left-1.5 top-1.5 rounded-full bg-accent px-2 text-xs font-medium text-accent-fg">✓</span>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => removeUpload(u.id)}
                    className="absolute right-1.5 top-1.5 rounded-full bg-black/55 px-2 text-xs text-white"
                    aria-label="Delete photo"
                  >
                    ✕
                  </button>
                  {u.cutoutStatus === "pending" ? (
                    <span className="absolute bottom-1.5 left-1.5 rounded bg-black/55 px-1.5 text-[10px] text-white">preparing…</span>
                  ) : null}
                </div>
              );
            })}
            <label className="flex aspect-[3/4] cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-line text-sm text-muted hover:bg-card">
              {uploading ? <Spinner /> : <span className="text-2xl">＋</span>}
              <span>{uploading ? "Checking…" : "Add photo"}</span>
              <input
                data-testid="photo-input"
                type="file"
                accept="image/*"
                multiple
                className="sr-only"
                onChange={(e) => onFiles(e.target.files)}
              />
            </label>
          </div>
          {messages.map((m, i) => (
            <Notice key={i} tone={m.tone}>
              {m.text}
            </Notice>
          ))}
          <p className="text-xs text-muted">
            Only photos of you. Photos that don't match your verified selfie are rejected and deleted within 24 hours.
          </p>
        </section>
      )}

      {step === 1 && (
        <section className="space-y-4">
          <div>
            <h1 className="text-xl font-semibold">Pick a scene</h1>
            <p className="text-[15px] text-muted">Choose a preset, describe your own, or both.</p>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {props.presets.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={draft.presetId === p.id}
                onClick={() => update({ presetId: draft.presetId === p.id ? null : p.id })}
                className={cx(
                  "rounded-2xl border-2 bg-card p-1.5 text-left",
                  draft.presetId === p.id ? "border-accent" : "border-transparent",
                )}
              >
                <PresetSwatch gradient={p.gradient} className="aspect-[4/3]" />
                <div className="px-1 pb-0.5 pt-1.5">
                  <div className="text-sm font-medium leading-tight">{p.name}</div>
                  <div className="truncate text-xs text-muted">{p.description}</div>
                </div>
              </button>
            ))}
          </div>
          <div>
            <Label htmlFor="scene-text" hint={preset ? "(optional, changes the preset)" : undefined}>
              {preset ? `Change something about "${preset.name}"` : "Or describe your own scene"}
            </Label>
            <Textarea
              id="scene-text"
              maxLength={400}
              value={draft.userText}
              onChange={(e) => update({ userText: e.target.value })}
              placeholder={preset ? "e.g. at sunset, with a sailboat in the distance" : "e.g. a lighthouse on a rocky coast at dawn"}
            />
            <p className="mt-1 text-xs text-muted">Don't name real people. No nudity, children, violence or official settings.</p>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="space-y-4">
          <div>
            <h1 className="text-xl font-semibold">Companions</h1>
            <p className="text-[15px] text-muted">
              Add AI-generated adults to the photo. They are made from text only and aren't real people.
            </p>
          </div>
          <Card className="space-y-4">
            <label className="flex items-center justify-between gap-3">
              <span className="font-medium">Add companions</span>
              <input
                type="checkbox"
                role="switch"
                aria-checked={draft.companionsOn}
                className="size-5 accent-[var(--accent)]"
                checked={draft.companionsOn}
                onChange={(e) => update({ companionsOn: e.target.checked })}
              />
            </label>
            {draft.companionsOn ? (
              <div className="space-y-4">
                <div>
                  <Label>How many</Label>
                  <div className="flex items-center gap-3">
                    <Button
                      variant="secondary"
                      type="button"
                      aria-label="Fewer"
                      onClick={() => update({ companions: { ...draft.companions, count: Math.max(1, draft.companions.count - 1) } })}
                    >
                      −
                    </Button>
                    <span className="w-6 text-center text-lg font-semibold tabular-nums" aria-live="polite">
                      {draft.companions.count}
                    </span>
                    <Button
                      variant="secondary"
                      type="button"
                      aria-label="More"
                      onClick={() =>
                        update({
                          companions: { ...draft.companions, count: Math.min(props.options.maxCompanions, draft.companions.count + 1) },
                        })
                      }
                    >
                      ＋
                    </Button>
                  </div>
                  {draft.companions.count > 4 ? (
                    <p className="mt-1.5 text-xs text-warn">
                      Groups above 4 make each face small. Expect fewer results that pass our checks.
                    </p>
                  ) : null}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="ages">Ages</Label>
                    <Select
                      id="ages"
                      value={draft.companions.ages}
                      onChange={(e) => update({ companions: { ...draft.companions, ages: e.target.value } })}
                    >
                      {props.options.ages.map((a) => (
                        <option key={a}>{a}</option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="genders">Mix</Label>
                    <Select
                      id="genders"
                      value={draft.companions.genders}
                      onChange={(e) => update({ companions: { ...draft.companions, genders: e.target.value } })}
                    >
                      {props.options.genders.map((a) => (
                        <option key={a}>{a}</option>
                      ))}
                    </Select>
                  </div>
                </div>
                <div>
                  <Label>Mood and action</Label>
                  <div className="flex flex-wrap gap-2">
                    {props.options.moods.map((m) => (
                      <Chip
                        key={m}
                        active={draft.companions.mood === m}
                        onClick={() => update({ companions: { ...draft.companions, mood: m } })}
                      >
                        {m}
                      </Chip>
                    ))}
                  </div>
                </div>
                <div>
                  <Label>Where</Label>
                  <div className="flex flex-wrap gap-2">
                    {(["beside", "around", "background"] as const).map((p) => (
                      <Chip
                        key={p}
                        active={draft.companions.placement === p}
                        onClick={() => update({ companions: { ...draft.companions, placement: p } })}
                      >
                        {p === "beside" ? "Beside me" : p === "around" ? "Around me" : "In the background"}
                      </Chip>
                    ))}
                  </div>
                </div>
                <div>
                  <Label htmlFor="companion-text" hint="Optional">
                    Describe them
                  </Label>
                  <Textarea
                    id="companion-text"
                    maxLength={MAX_COMPANION_DESCRIPTION}
                    value={draft.companions.description ?? ""}
                    onChange={(e) => update({ companions: { ...draft.companions, description: e.target.value } })}
                    placeholder="e.g. a woman with curly red hair in a green sweater, and a tall man with a beard"
                  />
                  <p className="mt-1 text-xs text-muted">
                    Left empty, we pick different-looking people for each picture. Don't name real people.
                  </p>
                </div>
                <p className="text-xs text-muted">Adults only. Faces that resemble a real famous person are discarded automatically.</p>
              </div>
            ) : (
              <p className="text-sm text-muted">Off: just you in the scene.</p>
            )}
          </Card>
        </section>
      )}

      {step === 3 && (
        <section className="space-y-5">
          <h1 className="text-xl font-semibold">Options</h1>
          <div className="grid gap-2.5">
            {(
              [
                [
                  "exact",
                  "Keep me exact",
                  "Your photo stays pixel for pixel. We build the scene around you and match the light. Your pose and outfit stay the same.",
                ],
                [
                  "reimagine",
                  "Reimagine",
                  "We redraw you from your photos in a new pose or outfit. More flexible, with more risk the face drifts.",
                ],
              ] as const
            ).map(([value, title, text]) => (
              <button
                key={value}
                type="button"
                aria-pressed={draft.mode === value}
                disabled={value === "exact" && !exactAvailable}
                onClick={() => update({ mode: value })}
                className={cx(
                  "rounded-2xl border-2 bg-card p-4 text-left disabled:opacity-50",
                  draft.mode === value ? "border-accent" : "border-line",
                )}
              >
                <div className="font-medium">{title}</div>
                <div className="mt-0.5 text-sm text-muted">{text}</div>
                {value === "exact" && !exactAvailable ? (
                  <div className="mt-1 text-xs text-warn">We couldn't cut you out of the selected photos cleanly.</div>
                ) : null}
              </button>
            ))}
          </div>
          <div>
            <Label>Outfit</Label>
            <div className="flex flex-wrap gap-2">
              {props.options.outfits.map((o) => (
                <Chip
                  key={o.value}
                  active={(draft.mode === "exact" ? "keep" : draft.outfit) === o.value}
                  disabled={draft.mode === "exact" && o.value !== "keep"}
                  onClick={() => update({ outfit: o.value })}
                >
                  {o.label}
                </Chip>
              ))}
            </div>
            {draft.mode === "exact" ? (
              <p className="mt-1.5 text-xs text-muted">Keep me exact keeps your own clothes. Switch to Reimagine to change outfits.</p>
            ) : null}
          </div>
          <div>
            <Label>Photo style</Label>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(PHOTO_STYLES) as PhotoStyle[]).map((k) => (
                <Chip key={k} active={draft.style === k} onClick={() => update({ style: k, grain: grainByDefault(k) })}>
                  {PHOTO_STYLES[k].label}
                </Chip>
              ))}
            </div>
            <p className="mt-1.5 text-xs text-muted">{PHOTO_STYLES[draft.style].hint}</p>
            <label className="mt-3 flex items-center justify-between gap-3 text-sm">
              <span>
                <span className="font-medium">Film grain</span>
                <span className="block text-xs text-muted">A fine grain and softer tones, like a print from film.</span>
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-checked={draft.grain}
                aria-label="Film grain"
                className="size-5 accent-[var(--accent)]"
                checked={draft.grain}
                onChange={(e) => update({ grain: e.target.checked })}
              />
            </label>
          </div>
          {draft.mode === "reimagine" ? (
            <>
              <div>
                <Label>Framing</Label>
                <div className="flex flex-wrap gap-2">
                  {(Object.keys(FRAMINGS) as Framing[]).map((k) => (
                    <Chip key={k} active={draft.framing === k} onClick={() => update({ framing: k })}>
                      {FRAMINGS[k].label}
                    </Chip>
                  ))}
                </div>
                <p className="mt-1.5 text-xs text-muted">{FRAMINGS[draft.framing].hint}</p>
              </div>
              <div>
                <Label>Expression</Label>
                <div className="flex flex-wrap gap-2">
                  {(Object.keys(EXPRESSIONS) as Expression[]).map((k) => (
                    <Chip key={k} active={draft.expression === k} onClick={() => update({ expression: k })}>
                      {EXPRESSIONS[k].label}
                    </Chip>
                  ))}
                </div>
                <p className="mt-1.5 text-xs text-muted">{EXPRESSIONS[draft.expression].hint}</p>
              </div>
            </>
          ) : (
            <p className="text-xs text-muted">
              Keep me exact keeps your own pose and expression. Switch to Reimagine for framing and expression.
            </p>
          )}
          <div>
            <Label>Shape</Label>
            <div className="grid grid-cols-4 gap-2">
              {ASPECTS.map((a) => (
                <button
                  key={a.value}
                  type="button"
                  aria-pressed={draft.aspect === a.value}
                  onClick={() => update({ aspect: a.value })}
                  className={cx(
                    "flex flex-col items-center gap-1.5 rounded-xl border-2 bg-card px-1 py-2.5 text-xs",
                    draft.aspect === a.value ? "border-accent" : "border-line",
                  )}
                >
                  <span
                    className="block rounded-sm bg-line"
                    style={{ width: (a.w / Math.max(a.w, a.h)) * 28, height: (a.h / Math.max(a.w, a.h)) * 28 }}
                  />
                  {a.value}
                </button>
              ))}
            </div>
          </div>
        </section>
      )}

      {step === 4 && (
        <section className="space-y-4">
          <h1 className="text-xl font-semibold">Ready</h1>
          <Card className="space-y-2 text-[15px]">
            <Row label="Photos">{draft.selected.length}</Row>
            <Row label="Scene">{[preset?.name, draft.userText.trim() && `"${draft.userText.trim()}"`].filter(Boolean).join(" + ")}</Row>
            <Row label="Companions">
              {companions.count
                ? `${companions.count} · ${companions.ages} · ${companions.mood} · ${companions.placement}${draft.companions.description?.trim() ? " · described" : ""}`
                : "None"}
            </Row>
            <Row label="Mode">{draft.mode === "exact" ? "Keep me exact" : "Reimagine"}</Row>
            {draft.mode === "reimagine" ? (
              <Row label="Outfit">{props.options.outfits.find((o) => o.value === draft.outfit)?.label}</Row>
            ) : null}
            <Row label="Style">{`${PHOTO_STYLES[draft.style].label}${draft.grain ? " · film grain" : ""}`}</Row>
            {draft.mode === "reimagine" ? (
              <Row label="Framing and expression">{`${FRAMINGS[draft.framing].label} · ${EXPRESSIONS[draft.expression].label}`}</Row>
            ) : null}
            <Row label="Shape">{draft.aspect}</Row>
          </Card>
          <p className="text-sm text-muted">
            We'll make {props.versions.made} versions, check each for likeness, realism and safety, and show you the best{" "}
            {props.versions.shown}. Uses {props.cost} credit · you have {props.credits}.
          </p>
          {props.compare?.length ? <CompareNote plan={props.compare} /> : null}
          {error ? <Notice tone="danger">{error}</Notice> : null}
          {props.credits < props.cost ? (
            <ButtonLink href="/credits" block>
              Get credits
            </ButtonLink>
          ) : (
            <Button block onClick={generate} disabled={submitting}>
              {submitting ? "Starting…" : "Generate"}
            </Button>
          )}
        </section>
      )}

      <div className="mt-6 flex items-center justify-between gap-3">
        <Button variant="ghost" onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0}>
          Back
        </Button>
        {step < 4 ? (
          <Button onClick={() => setStep((s) => Math.min(4, s + 1))} disabled={!canNext}>
            Next
          </Button>
        ) : (
          <Link href="/library" className="text-sm text-muted underline-offset-2 hover:underline">
            Your library
          </Link>
        )}
      </div>
      {step === 3 && draft.mode === "exact" && !exactAvailable ? <Badge tone="warn">Pick Reimagine to continue</Badge> : null}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-muted">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  );
}
