import { metrics } from "@app/core/admin";
import { env } from "@app/core/env";
import Link from "next/link";
import { Card, cx, Stat } from "@/components/ui";

export const dynamic = "force-dynamic";

const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${Math.round(v * 100)}%`);
const usd = (v: number | null | undefined, d = 3) => (v === null || v === undefined ? "—" : `$${Number(v).toFixed(d)}`);
const secs = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${Number(v).toFixed(1)}s`);

export default async function AdminMetrics({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const days = Math.min(90, Math.max(1, Number((await searchParams).days ?? 7) || 7));
  const m = await metrics(days);
  const total = m.requests.reduce((s, r) => s + r.n, 0);
  return (
    <div className="space-y-6">
      <div className="flex items-baseline justify-between gap-4">
        <h1 className="text-2xl font-semibold">Metrics & costs</h1>
        <div className="flex gap-1 text-sm">
          {[1, 7, 30].map((d) => (
            <Link
              key={d}
              href={`/admin?days=${d}`}
              className={cx("rounded-full border px-3 py-1", d === days ? "border-accent bg-accent-soft text-accent" : "border-line")}
            >
              {d}d
            </Link>
          ))}
        </div>
      </div>
      <p className="text-sm text-muted">
        Primary model <b>{env().PRIMARY_MODEL}</b>
        {env().FALLBACK_MODEL ? ` · fallback ${env().FALLBACK_MODEL}` : ""} · face {env().FACE_DRIVER} · judge{" "}
        {env().LLM_DRIVER === "claude" ? env().LLM_JUDGE_MODEL : "mock"}
      </p>
      <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Requests" value={total} sub={m.requests.map((r) => `${r.status} ${r.n}`).join(" · ") || "none"} />
        <Stat
          label="First results p50 / p90"
          value={`${secs(m.latency.p50)} / ${secs(m.latency.p90)}`}
          sub={`within 45s: ${pct(m.latency.within45)} (target 90%)`}
        />
        <Stat
          label="Cost per request"
          value={usd(m.cost.per_request)}
          sub={`total ${usd(m.cost.total, 2)} · ${Number(m.cost.batches).toFixed(2)} batches avg`}
        />
        <Stat
          label="Candidate pass rate"
          value={pct(m.candidates.passRate)}
          sub={`${m.candidates.passed}/${m.candidates.total} candidates`}
        />
        <Stat label="Gate B · downloaded" value={pct(m.gateB.downloadRate)} sub="requests with ≥1 download (target ≥60%)" />
        <Stat label='Gate B · "not me"' value={pct(m.gateB.notMeRate)} sub="of results flagged (target <10%)" />
        <Stat label="Users" value={m.users.total} sub={`${m.users.active} active · ${m.users.new_users} new · ${m.users.buyers} buyers`} />
        <Stat label="Revenue" value={usd(m.revenue.cents / 100, 2)} sub={`${m.revenue.purchases} purchases`} />
      </section>

      <Card className="overflow-x-auto p-0">
        <div className="px-4 pt-4 font-semibold">Cost and latency by call (every model and check call is logged)</div>
        <table className="mt-2 w-full text-sm">
          <thead className="text-left text-muted">
            <tr>
              {["Provider", "Model", "Operation", "Calls", "Cost", "p50", "p90", "Errors"].map((h) => (
                <th key={h} className="px-4 py-2 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {m.byModel.map((r) => (
              <tr key={`${r.provider}-${r.model}-${r.operation}`} className="border-t border-line">
                <td className="px-4 py-2">{r.provider}</td>
                <td className="px-4 py-2">{r.model}</td>
                <td className="px-4 py-2">{r.operation}</td>
                <td className="px-4 py-2 tabular-nums">{r.calls}</td>
                <td className="px-4 py-2 tabular-nums">{usd(r.cost)}</td>
                <td className="px-4 py-2 tabular-nums">{Math.round(r.p50_ms)} ms</td>
                <td className="px-4 py-2 tabular-nums">{Math.round(r.p90_ms)} ms</td>
                <td className={cx("px-4 py-2 tabular-nums", r.errors > 0 && "text-danger")}>{r.errors}</td>
              </tr>
            ))}
            {m.byModel.length === 0 ? (
              <tr>
                <td className="px-4 py-3 text-muted" colSpan={8}>
                  No calls in this window.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Card>

      <Card>
        <div className="mb-2 font-semibold">Why candidates failed</div>
        <div className="flex flex-wrap gap-2 text-sm">
          {m.failReasons.map((r) => (
            <span
              key={r.reason}
              className={cx(
                "rounded-full px-3 py-1",
                r.reason.startsWith("unsafe") || r.reason === "celebrity" ? "bg-danger-soft text-danger" : "bg-line/60",
              )}
            >
              {r.reason} · {r.n}
            </span>
          ))}
          {m.failReasons.length === 0 ? <span className="text-muted">None.</span> : null}
        </div>
      </Card>
    </div>
  );
}
