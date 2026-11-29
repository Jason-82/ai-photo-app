import { userDetail } from "@app/core/admin";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminAction } from "@/components/admin-action";
import { Badge, Card } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function AdminUser({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await userDetail(id).catch(() => null);
  if (!data) notFound();
  const { user: u, requests, flags, verifications } = data;
  const ep = `/api/admin/users/${u.id}`;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{u.email}</h1>
        <Badge tone={u.status === "active" ? "ok" : "danger"}>{u.status}</Badge>
        {u.role === "admin" ? <Badge tone="accent">admin</Badge> : null}
      </div>
      <Card className="grid gap-1 text-sm sm:grid-cols-2">
        <div>Credits: {u.credits}</div>
        <div>Joined: {u.createdAt.toLocaleString()}</div>
        <div>Last active: {u.lastActiveAt.toLocaleString()}</div>
        <div>Sign-in: {u.authProvider ?? "email"}</div>
        <div>Age confirmed: {u.ageConfirmedAt?.toLocaleDateString() ?? "no"}</div>
        <div>Status reason: {u.statusReason ?? "—"}</div>
      </Card>
      <Card className="space-y-3">
        <div className="font-medium">Actions</div>
        {u.status === "active" || u.status === "onboarding" ? (
          <>
            <AdminAction
              endpoint={ep}
              body={{ action: "suspend" }}
              label="Suspend"
              variant="danger"
              noteField={{ name: "reason", placeholder: "Reason", required: true }}
            />
            <AdminAction
              endpoint={ep}
              body={{ action: "ban" }}
              label="Ban"
              variant="danger"
              confirm="Ban this user?"
              noteField={{ name: "reason", placeholder: "Reason", required: true }}
            />
          </>
        ) : (
          <AdminAction endpoint={ep} body={{ action: "reinstate" }} label="Reinstate" />
        )}
        <AdminAction
          endpoint={ep}
          body={{ action: "adjust_credits", note: "admin adjustment" }}
          label="Adjust credits"
          noteField={{ name: "delta", placeholder: "+/- credits", type: "number", required: true }}
        />
        <AdminAction endpoint={ep} body={{ action: "require_reverify" }} label="Require a new selfie check" />
        {u.role !== "admin" ? (
          <AdminAction
            endpoint={ep}
            body={{ action: "make_admin" }}
            label="Make admin"
            confirm="Give this user admin access?"
            variant="ghost"
          />
        ) : null}
        <AdminAction
          endpoint={ep}
          body={{ action: "delete_account" }}
          label="Delete account and data"
          variant="danger"
          confirm="Permanently delete this account and all its data?"
        />
      </Card>
      <Card>
        <div className="mb-2 font-medium">Selfie checks</div>
        <ul className="space-y-1 text-sm">
          {verifications.map((v) => (
            <li key={v.id}>
              {v.status} · liveness {v.livenessScore?.toFixed(1) ?? "—"} · age {v.ageLow ?? "?"}–{v.ageHigh ?? "?"} ·{" "}
              {v.createdAt.toLocaleString()}
              {v.flaggedForReview ? <Badge tone="warn">review</Badge> : null}
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <div className="mb-2 font-medium">Recent requests</div>
        <ul className="space-y-1 text-sm">
          {requests.map((r) => (
            <li key={r.id}>
              {r.createdAt.toLocaleString()} · {r.kind} · {r.mode} · {r.scenePreset ?? "custom"} {r.userText ? `"${r.userText}"` : ""} ·{" "}
              <b>{r.status}</b> · ${Number(r.costUsd).toFixed(3)}
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <div className="mb-2 font-medium">Flags</div>
        <ul className="space-y-1 text-sm">
          {flags.map((f) => (
            <li key={f.id}>
              <Link className="underline" href={`/admin/flags/${f.id}`}>
                {f.reason}
              </Link>{" "}
              · {f.status} · {f.createdAt.toLocaleString()}
            </li>
          ))}
          {flags.length === 0 ? <li className="text-muted">None.</li> : null}
        </ul>
      </Card>
    </div>
  );
}
