"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Input, Label, Notice, Select, Textarea } from "@/components/ui";
import { api } from "@/lib/client";

const TAGS = ["beach", "pool", "water", "snow", "mountain", "city", "night", "indoor", "nature", "desert", "boat"];

type Preset = {
  id: string;
  name: string;
  description: string;
  scene: string;
  timeOfDay: string;
  lighting: string;
  cameraStyle: string;
  tags: string[];
  gradient: string[];
  sortOrder: number;
  active: boolean;
};

function useSave(endpoint: string) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(body: unknown, after?: () => void) {
    setBusy(true);
    setError(null);
    try {
      await api(endpoint, { body });
      after?.();
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return { save, error, busy };
}

export function PresetEditor({ preset }: { preset: Preset | null }) {
  const [open, setOpen] = useState(false);
  const [p, setP] = useState<Preset>(
    preset ?? {
      id: "",
      name: "",
      description: "",
      scene: "",
      timeOfDay: "afternoon",
      lighting: "natural daylight",
      cameraStyle: "35mm travel photo",
      tags: [],
      gradient: ["#7aa7c7", "#e9d8a6"],
      sortOrder: 100,
      active: true,
    },
  );
  const { save, error, busy } = useSave("/api/admin/presets");
  if (!open) {
    return (
      <Button
        variant={preset ? "ghost" : "secondary"}
        className={preset ? "self-start px-2 py-1 text-sm" : ""}
        onClick={() => setOpen(true)}
      >
        {preset ? "Edit" : "Add a preset"}
      </Button>
    );
  }
  const set = (patch: Partial<Preset>) => setP((x) => ({ ...x, ...patch }));
  return (
    <div className="w-full space-y-2 rounded-xl border border-line bg-bg p-3 text-sm">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <Label>Id (slug)</Label>
          <Input value={p.id} disabled={Boolean(preset)} onChange={(e) => set({ id: e.target.value })} />
        </div>
        <div>
          <Label>Name</Label>
          <Input value={p.name} onChange={(e) => set({ name: e.target.value })} />
        </div>
      </div>
      <Label>Card description</Label>
      <Input value={p.description} onChange={(e) => set({ description: e.target.value })} />
      <Label hint="(sent to the model; avoid 'beautiful' and 'perfect')">Scene</Label>
      <Textarea value={p.scene} onChange={(e) => set({ scene: e.target.value })} />
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <Label>Time of day</Label>
          <Input value={p.timeOfDay} onChange={(e) => set({ timeOfDay: e.target.value })} />
        </div>
        <div>
          <Label>Lighting</Label>
          <Input value={p.lighting} onChange={(e) => set({ lighting: e.target.value })} />
        </div>
        <div>
          <Label>Camera</Label>
          <Input value={p.cameraStyle} onChange={(e) => set({ cameraStyle: e.target.value })} />
        </div>
      </div>
      <Label hint="(beach, pool and boat allow swimwear)">Tags</Label>
      <div className="flex flex-wrap gap-2">
        {TAGS.map((t) => (
          <label key={t} className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={p.tags.includes(t)}
              onChange={(e) => set({ tags: e.target.checked ? [...p.tags, t] : p.tags.filter((x) => x !== t) })}
            />
            {t}
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1">
          Colors{" "}
          <input
            type="color"
            aria-label="Top color"
            value={p.gradient[0]}
            onChange={(e) => set({ gradient: [e.target.value, p.gradient[1] ?? "#ffffff"] })}
          />
          <input
            type="color"
            aria-label="Bottom color"
            value={p.gradient[1]}
            onChange={(e) => set({ gradient: [p.gradient[0] ?? "#000000", e.target.value] })}
          />
        </div>
        <div className="flex items-center gap-1">
          Order{" "}
          <Input
            type="number"
            aria-label="Sort order"
            className="w-20"
            value={p.sortOrder}
            onChange={(e) => set({ sortOrder: Number(e.target.value) })}
          />
        </div>
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={p.active} onChange={(e) => set({ active: e.target.checked })} /> Visible
        </label>
      </div>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => save(p, () => setOpen(false))}>
          Save
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

type Pack = {
  id: string;
  name: string;
  credits: number;
  priceCents: number;
  stripePriceId: string | null;
  badge: string | null;
  active: boolean;
  sortOrder: number;
};

export function PackEditor({ pack }: { pack: Pack | null }) {
  const [open, setOpen] = useState(false);
  const [p, setP] = useState<Pack>(
    pack ?? { id: "", name: "", credits: 10, priceCents: 999, stripePriceId: null, badge: null, active: true, sortOrder: 10 },
  );
  const { save, error, busy } = useSave("/api/admin/packs");
  if (!open) {
    return (
      <Button variant={pack ? "ghost" : "secondary"} className={pack ? "px-2 py-1 text-sm" : ""} onClick={() => setOpen(true)}>
        {pack ? "Edit" : "Add a pack"}
      </Button>
    );
  }
  const set = (patch: Partial<Pack>) => setP((x) => ({ ...x, ...patch }));
  return (
    <div className="space-y-2 rounded-xl border border-line bg-bg p-3 text-sm">
      <div className="grid grid-cols-2 gap-2">
        <Input placeholder="id" value={p.id} disabled={Boolean(pack)} onChange={(e) => set({ id: e.target.value })} />
        <Input placeholder="Name" value={p.name} onChange={(e) => set({ name: e.target.value })} />
        <Input type="number" placeholder="Credits" value={p.credits} onChange={(e) => set({ credits: Number(e.target.value) })} />
        <Input
          type="number"
          placeholder="Price (cents)"
          value={p.priceCents}
          onChange={(e) => set({ priceCents: Number(e.target.value) })}
        />
        <Input
          placeholder="Stripe price id (optional)"
          value={p.stripePriceId ?? ""}
          onChange={(e) => set({ stripePriceId: e.target.value || null })}
        />
        <Input placeholder="Badge (optional)" value={p.badge ?? ""} onChange={(e) => set({ badge: e.target.value || null })} />
      </div>
      <label className="flex items-center gap-1">
        <input type="checkbox" checked={p.active} onChange={(e) => set({ active: e.target.checked })} /> Visible
      </label>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => save(p, () => setOpen(false))}>
          Save
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function RuleEditor() {
  const [pattern, setPattern] = useState("");
  const [isRegex, setIsRegex] = useState(false);
  const [category, setCategory] = useState("real_person");
  const { save, error, busy } = useSave("/api/admin/rules");
  return (
    <div className="flex flex-wrap items-end gap-2 text-sm">
      <div className="min-w-56 flex-1">
        <Label>Word, name or pattern</Label>
        <Input value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="e.g. a public figure's name" />
      </div>
      <div>
        <Label>Category</Label>
        <Select value={category} onChange={(e) => setCategory(e.target.value)}>
          {["real_person", "sexual", "minors", "violence", "hate", "drugs", "official_or_evidence", "deception"].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </Select>
      </div>
      <label className="flex items-center gap-1 pb-3">
        <input type="checkbox" checked={isRegex} onChange={(e) => setIsRegex(e.target.checked)} /> regex
      </label>
      <Button
        disabled={busy || pattern.trim().length < 2}
        onClick={() => save({ pattern: pattern.trim(), isRegex, category }, () => setPattern(""))}
      >
        Add rule
      </Button>
      {error ? (
        <Notice tone="danger" className="w-full">
          {error}
        </Notice>
      ) : null}
    </div>
  );
}
