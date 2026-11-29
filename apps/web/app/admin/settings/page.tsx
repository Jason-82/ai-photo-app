import { listContentRules } from "@app/core/admin";
import { getDb } from "@app/core/db/client";
import { creditPacks, presets } from "@app/core/db/schema";
import { asc } from "drizzle-orm";
import { AdminAction } from "@/components/admin-action";
import { Card, PresetSwatch } from "@/components/ui";
import { PackEditor, PresetEditor, RuleEditor } from "./editors";

export const dynamic = "force-dynamic";

export default async function AdminSettings() {
  const [ps, packs, rules] = await Promise.all([
    getDb().select().from(presets).orderBy(asc(presets.sortOrder)),
    getDb().select().from(creditPacks).orderBy(asc(creditPacks.sortOrder)),
    listContentRules(),
  ]);
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h1 className="text-2xl font-semibold">Scene presets</h1>
        <div className="grid gap-3 md:grid-cols-2">
          {ps.map((p) => (
            <Card key={p.id} className="flex gap-3 p-3">
              <PresetSwatch gradient={p.gradient} className="size-16 shrink-0" />
              <div className="min-w-0 flex-1 text-sm">
                <div className="font-medium">
                  {p.name} {!p.active ? <span className="text-muted">(hidden)</span> : null}
                </div>
                <div className="line-clamp-2 text-muted">{p.scene}</div>
                <div className="text-xs text-muted">{p.tags.join(", ")}</div>
              </div>
              <PresetEditor
                preset={{
                  id: p.id,
                  name: p.name,
                  description: p.description,
                  scene: p.scene,
                  timeOfDay: p.timeOfDay,
                  lighting: p.lighting,
                  cameraStyle: p.cameraStyle,
                  tags: p.tags,
                  gradient: p.gradient,
                  sortOrder: p.sortOrder,
                  active: p.active,
                }}
              />
            </Card>
          ))}
        </div>
        <PresetEditor preset={null} />
      </section>
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Credit packs</h2>
        <p className="text-sm text-muted">Prices are placeholders. Remember Stripe's fixed fee per charge when setting small packs.</p>
        <div className="grid gap-3 md:grid-cols-3">
          {packs.map((p) => (
            <Card key={p.id} className="space-y-1 p-4 text-sm">
              <div className="font-medium">
                {p.name} {!p.active ? <span className="text-muted">(hidden)</span> : null}
              </div>
              <div>
                {p.credits} credits · ${(p.priceCents / 100).toFixed(2)} · ${(p.priceCents / 100 / p.credits).toFixed(2)}/credit
              </div>
              <div className="text-xs text-muted">Stripe price: {p.stripePriceId ?? "inline price"}</div>
              <PackEditor pack={p} />
            </Card>
          ))}
        </div>
        <PackEditor pack={null} />
      </section>
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Extra content rules</h2>
        <p className="text-sm text-muted">
          Built-in rules (nudity, minors, public figures, violence, hate, drugs, official settings, deception) always apply. Add names or
          phrases to block here; they take effect immediately.
        </p>
        <Card className="divide-y divide-line p-0">
          {rules.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
              <code className="rounded bg-bg px-1.5">{r.pattern}</code>
              <span className="text-muted">
                {r.isRegex ? "regex" : "word"} · {r.category}
              </span>
              <div className="ml-auto">
                <AdminAction endpoint={`/api/admin/rules/${r.id}`} method="DELETE" body={{}} label="Remove" variant="ghost" />
              </div>
            </div>
          ))}
          {rules.length === 0 ? <div className="px-4 py-3 text-sm text-muted">No extra rules.</div> : null}
        </Card>
        <RuleEditor />
      </section>
    </div>
  );
}
