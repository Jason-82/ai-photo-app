import { env } from "@app/core/env";
import type { Metadata, Viewport } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { currentUser } from "@/lib/session";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: env().APP_NAME, template: `%s · ${env().APP_NAME}` },
  description: "Realistic photos of you, somewhere else. Only you, always labeled as AI.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  const app = env().APP_NAME;
  const active = user?.status === "active";
  return (
    <html lang="en">
      <body className="min-h-dvh font-sans">
        <header className="sticky top-0 z-20 border-b border-line/70 bg-bg/90 backdrop-blur">
          <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
            <Link href={active ? "/create" : "/"} className="text-[17px] font-semibold tracking-tight">
              {app}
            </Link>
            <nav className="flex items-center gap-0.5 whitespace-nowrap text-sm sm:gap-1">
              {active ? (
                <>
                  <Link className="rounded-lg px-2 py-1.5 hover:bg-line/50 sm:px-3" href="/create">
                    Create
                  </Link>
                  <Link className="rounded-lg px-2 py-1.5 hover:bg-line/50 sm:px-3" href="/library">
                    Library
                  </Link>
                  <Link
                    className="rounded-lg px-2 py-1.5 tabular-nums hover:bg-line/50 sm:px-3"
                    href="/credits"
                    aria-label={`${user.credits} credits`}
                  >
                    {user.credits} cr
                  </Link>
                  <Link className="rounded-lg px-2 py-1.5 hover:bg-line/50 sm:px-3" href="/settings" aria-label="Settings">
                    ⚙︎
                  </Link>
                </>
              ) : user ? (
                <Link className="rounded-lg px-2 py-1.5 hover:bg-line/50 sm:px-3" href="/onboarding">
                  Finish signing up
                </Link>
              ) : (
                <Link className="rounded-lg bg-accent px-3.5 py-1.5 font-medium text-accent-fg" href="/sign-in">
                  Sign in
                </Link>
              )}
              {user?.role === "admin" ? (
                <Link className="rounded-lg px-2 py-1.5 text-accent hover:bg-line/50 sm:px-3" href="/admin">
                  Admin
                </Link>
              ) : null}
            </nav>
          </div>
        </header>
        <main className="pb-16 pt-6">{children}</main>
        <footer className="border-t border-line/70 py-8 text-sm text-muted">
          <div className="mx-auto flex max-w-6xl flex-wrap gap-x-5 gap-y-2 px-4 sm:px-6">
            <span>
              {env().CONTENT_CREDENTIALS === "on"
                ? "Every image is made with AI and labeled with Content Credentials."
                : "Every image is made with AI."}
            </span>
            <Link href="/takedown" className="underline-offset-2 hover:underline">
              Report an image
            </Link>
            <Link href="/legal/terms" className="underline-offset-2 hover:underline">
              Terms
            </Link>
            <Link href="/legal/privacy" className="underline-offset-2 hover:underline">
              Privacy
            </Link>
            <Link href="/legal/biometric-policy" className="underline-offset-2 hover:underline">
              Biometric data policy
            </Link>
          </div>
        </footer>
      </body>
    </html>
  );
}
