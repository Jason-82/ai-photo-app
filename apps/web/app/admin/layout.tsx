import Link from "next/link";
import type { ReactNode } from "react";
import { Container } from "@/components/ui";
import { requireAdminPage } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin", robots: { index: false } };

const NAV: [string, string][] = [
  ["/admin", "Metrics & costs"],
  ["/admin/takedowns", "Takedowns"],
  ["/admin/flags", "Flagged images"],
  ["/admin/users", "Users"],
  ["/admin/settings", "Presets, pricing & rules"],
];

export default async function AdminLayout({ children }: { children: ReactNode }) {
  await requireAdminPage();
  return (
    <Container wide>
      <nav className="mb-6 flex flex-wrap gap-1.5 text-sm">
        {NAV.map(([href, label]) => (
          <Link key={href} href={href} className="rounded-lg border border-line bg-card px-3 py-1.5 hover:bg-bg">
            {label}
          </Link>
        ))}
      </nav>
      {children}
    </Container>
  );
}
