import { cx } from "./ui";

const STEPS = ["Sign in", "Age", "Consent", "Selfie check"];

export function OnboardingSteps({ current }: { current: number }) {
  return (
    <ol className="mb-6 flex gap-2 text-xs" aria-label="Signup progress">
      {STEPS.map((s, i) => (
        <li key={s} className="flex-1">
          <div className={cx("h-1.5 rounded-full", i <= current ? "bg-accent" : "bg-line")} />
          <div className={cx("mt-1.5", i === current ? "font-medium text-fg" : "text-muted")}>{s}</div>
        </li>
      ))}
    </ol>
  );
}
