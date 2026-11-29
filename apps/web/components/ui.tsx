import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export function Container({ children, wide = false, className }: { children: ReactNode; wide?: boolean; className?: string }) {
  return <div className={cx("mx-auto w-full px-4 sm:px-6", wide ? "max-w-6xl" : "max-w-xl", className)}>{children}</div>;
}

export function Card({ children, className, ...rest }: ComponentProps<"div">) {
  return (
    <div className={cx("rounded-2xl border border-line bg-card p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]", className)} {...rest}>
      {children}
    </div>
  );
}

type Variant = "primary" | "secondary" | "ghost" | "danger";
const VARIANTS: Record<Variant, string> = {
  primary: "bg-accent text-accent-fg hover:opacity-90 disabled:opacity-50",
  secondary: "border border-line bg-card text-fg hover:bg-bg disabled:opacity-50",
  ghost: "text-fg hover:bg-line/50 disabled:opacity-50",
  danger: "bg-danger text-white hover:opacity-90 disabled:opacity-50",
};
const base =
  "inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[15px] font-medium transition disabled:cursor-not-allowed";

export function Button({
  variant = "primary",
  className,
  block,
  ...rest
}: ComponentProps<"button"> & { variant?: Variant; block?: boolean }) {
  return <button className={cx(base, VARIANTS[variant], block && "w-full", className)} {...rest} />;
}

export function ButtonLink({
  variant = "primary",
  className,
  block,
  ...rest
}: ComponentProps<typeof Link> & { variant?: Variant; block?: boolean }) {
  return <Link className={cx(base, VARIANTS[variant], block && "w-full", className)} {...rest} />;
}

export function PageTitle({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="mb-5">
      <h1 className="text-2xl font-semibold tracking-tight">{children}</h1>
      {sub ? <p className="mt-1 text-[15px] text-muted">{sub}</p> : null}
    </div>
  );
}

export function Label({ children, htmlFor, hint }: { children: ReactNode; htmlFor?: string; hint?: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="mb-1.5 block text-sm font-medium">
      {children}
      {hint ? <span className="ml-1 font-normal text-muted">{hint}</span> : null}
    </label>
  );
}

const field =
  "w-full rounded-xl border border-line bg-card px-3.5 py-2.5 text-[15px] text-fg placeholder:text-muted/70 focus:border-accent focus:outline-none";

export function Input(props: ComponentProps<"input">) {
  return <input {...props} className={cx(field, props.className)} />;
}

export function Textarea(props: ComponentProps<"textarea">) {
  return <textarea {...props} className={cx(field, "min-h-24", props.className)} />;
}

export function Select(props: ComponentProps<"select">) {
  return <select {...props} className={cx(field, "appearance-none", props.className)} />;
}

type Tone = "neutral" | "accent" | "ok" | "warn" | "danger";
const TONES: Record<Tone, string> = {
  neutral: "bg-line/60 text-fg",
  accent: "bg-accent-soft text-accent",
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
  danger: "bg-danger-soft text-danger",
};

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={cx("inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium", TONES[tone])}>{children}</span>;
}

export function Notice({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <div className={cx("rounded-xl px-4 py-3 text-sm leading-relaxed", TONES[tone], className)}>{children}</div>;
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cx("inline-block size-4 animate-spin rounded-full border-2 border-current border-r-transparent", className)}
    />
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <Card className="p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {sub ? <div className="mt-0.5 text-xs text-muted">{sub}</div> : null}
    </Card>
  );
}

/** Placeholder art for a preset until real sample photos exist. */
export function PresetSwatch({ gradient, className }: { gradient: string[]; className?: string }) {
  const [a = "#7aa7c7", b = "#e9d8a6"] = gradient;
  return <div aria-hidden className={cx("rounded-xl", className)} style={{ background: `linear-gradient(160deg, ${a} 0%, ${b} 100%)` }} />;
}
