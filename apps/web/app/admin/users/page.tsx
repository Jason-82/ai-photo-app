import { searchUsers } from "@app/core/admin";
import Link from "next/link";
import { Badge, Card, Input } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function AdminUsers({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const q = (await searchParams).q ?? "";
  const rows = await searchUsers(q);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Users</h1>
      <form className="max-w-sm">
        <Input name="q" defaultValue={q} placeholder="Search by email" aria-label="Search by email" />
      </form>
      <Card className="divide-y divide-line p-0">
        {rows.map((u) => (
          <Link key={u.id} href={`/admin/users/${u.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm hover:bg-bg">
            <span className="font-medium">{u.email}</span>
            <Badge tone={u.status === "active" ? "ok" : u.status === "onboarding" ? "neutral" : "danger"}>{u.status}</Badge>
            {u.role === "admin" ? <Badge tone="accent">admin</Badge> : null}
            <span className="ml-auto text-muted tabular-nums">
              {u.credits} credits · joined {u.createdAt.toLocaleDateString()}
            </span>
          </Link>
        ))}
        {rows.length === 0 ? <div className="px-4 py-3 text-sm text-muted">No users found.</div> : null}
      </Card>
    </div>
  );
}
