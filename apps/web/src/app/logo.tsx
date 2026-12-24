// The mark: an S whose last stroke turns into a backward arrow (restart from a step).
// Same drawing as public/favicon.svg, coloured with theme tokens so it follows dark mode.
import { cx } from "@/utils/cx";

export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cx("size-7 shrink-0", className)}>
      <rect width="32" height="32" rx="8" className="fill-text-primary" />
      <g fill="none" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" className="stroke-background-primary-default">
        <path d="M21.5 10.2c-.9-1.7-2.9-2.7-5.4-2.7-3.3 0-5.3 1.7-5.3 4 0 2.6 2.4 3.4 5.3 4.1 3 .8 5.4 1.7 5.4 4.4 0 2.4-2.2 4.2-5.5 4.2h-5.4" />
        <path d="M13.3 20.9l-2.7 2.8 2.7 2.8" />
      </g>
    </svg>
  );
}
