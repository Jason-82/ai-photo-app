import type { ReactNode } from "react";
import { Container, Notice } from "./ui";

export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <Container>
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-1 text-sm text-muted">Last updated {updated}</p>
      <Notice tone="warn" className="my-4">
        Draft for counsel review. Not yet approved for launch.
      </Notice>
      <div className="space-y-4 text-[15px] leading-relaxed [&_h2]:mt-6 [&_h2]:font-semibold [&_li]:ml-5 [&_li]:list-disc [&_table]:w-full [&_td]:border-b [&_td]:border-line [&_td]:py-1.5 [&_td]:pr-3 [&_th]:border-b [&_th]:border-line [&_th]:py-1.5 [&_th]:pr-3 [&_th]:text-left">
        {children}
      </div>
    </Container>
  );
}
