// Small shared pieces: polling, chips for step state, message viewer.
import { useCallback, useEffect, useRef, useState } from "react";
import { RiInformationLine } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { Chip, type ChipColor } from "@/components/base/badges/chip";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { bodyText, type HttpMessage, type PolicyMode } from "@/api";
import { cx } from "@/utils/cx";

/** Load now, then again every `ms` while mounted. `reload` forces a fetch. */
export function usePoll<T>(load: (() => Promise<T>) | null, ms: number, deps: unknown[]): { data: T | undefined; error: string | null; reload: () => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    setData(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    let alive = true;
    let inflight = false;
    // one request at a time per poll: a slow answer must not pile up and use the browser's few connections to the host
    const run = async () => {
      if (!loadRef.current || inflight) return;
      inflight = true;
      try {
        const v = await loadRef.current();
        if (alive) {
          setData(v);
          setError(null);
        }
      } catch (e) {
        if (alive) setError((e as Error).message);
      } finally {
        inflight = false;
      }
    };
    void run();
    const t = setInterval(run, ms);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick, ms]);

  return { data, error, reload };
}

const SOURCE: Record<PolicyMode, { color: ChipColor; label: string }> = {
  live: { color: "blue", label: "model" },
  recorded: { color: "gray", label: "recording" },
  edited: { color: "purple", label: "edited" },
};

export function SourceChip({ source }: { source: PolicyMode | null }) {
  if (!source) return <span className="text-body-2-regular text-text-tertiary">pending</span>;
  if (source === "live") return <span className="text-body-2-regular text-text-secondary">model</span>;
  return (
    <Chip variant="subtle" color={SOURCE[source].color}>
      {SOURCE[source].label}
    </Chip>
  );
}

export function StatusChip({ status }: { status: number | null }) {
  if (status === null) return <span className="text-body-2-regular text-text-tertiary">—</span>;
  const color: ChipColor = status >= 500 ? "rose" : status >= 400 ? "orange" : status >= 300 ? "yellow" : "lime";
  return (
    <Chip variant="subtle" color={color} className="font-mono">
      {status}
    </Chip>
  );
}

export function KindChip({ kind }: { kind: string }) {
  return (
    <Chip variant="caption" color={kind === "llm" ? "cyan" : "neutral"}>
      {kind === "llm" ? "LLM" : kind}
    </Chip>
  );
}

export function Ms({ value, title }: { value: number | null; title?: string }) {
  if (value === null || value === undefined) return <span className="text-text-tertiary">—</span>;
  return (
    <span title={title} className="whitespace-nowrap font-mono text-body-2-regular tabular-nums text-text-secondary">
      {value < 1000 ? `${value} ms` : `${(value / 1000).toFixed(1)} s`}
    </span>
  );
}

/** A recorded request or response, shown as text only: recorded bodies are untrusted. */
export function MessageView({ title, message, note }: { title: string; message: HttpMessage | undefined; note?: string }) {
  if (!message) return <div className="text-body-2-regular text-text-tertiary">Loading {title.toLowerCase()}…</div>;
  const body = bodyText(message.bodyB64);
  const headers = Object.entries(message.headers).sort(([a], [b]) => a.localeCompare(b));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <h4 className="text-body-semibold text-text-primary">{title}</h4>
        {note ? <span className="text-caption-1-regular text-text-tertiary">{note}</span> : null}
      </div>
      <div className="rounded-xl border border-separator-border bg-background-secondary-default p-3">
        <div className="font-mono text-caption-1-regular text-text-secondary">
          {message.method ? `${message.method} ${message.url}` : `HTTP ${message.status}`}
        </div>
        {headers.length ? (
          <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 font-mono text-caption-1-regular">
            {headers.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-text-tertiary">{k}</dt>
                <dd className={cx("break-all", v === "[redacted]" ? "text-text-tertiary italic" : "text-text-secondary")}>{v}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
      <ScrollCode className="max-h-80">{body.text || "(empty body)"}</ScrollCode>
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-40 items-center justify-center rounded-2xl border border-dashed border-separator-border p-6 text-center text-body-2-regular text-text-tertiary">{children}</div>;
}

/** A label with a small info button that explains it on hover or keyboard focus. */
export function Hint({ label, children, className }: { label: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-1", className)}>
      {label}
      <TooltipTrigger>
        {/* a react-aria Button: TooltipTrigger wires hover and focus through it, a plain <button> never opens the tooltip */}
        <AriaButton
          aria-label={typeof label === "string" ? `About ${label}` : "More about this"}
          className="rounded-full text-foreground-icon-tertiary outline-none hover:text-foreground-icon-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        >
          <RiInformationLine className="size-3.5" />
        </AriaButton>
        <Tooltip className="max-w-72 text-start">{children}</Tooltip>
      </TooltipTrigger>
    </span>
  );
}

/** Monospace text in a bounded scroll region, with the soft top edge once scrolled. Always LTR: it is code or data. */
export function ScrollCode({ children, className }: { children: string; className?: string }) {
  const fade = useScrollFade();
  return (
    <div className="relative overflow-hidden rounded-xl border border-separator-border bg-background-secondary-default">
      <pre
        dir="ltr"
        onScroll={fade.onScroll}
        className={cx("max-h-72 overflow-auto p-3 font-mono text-caption-1-regular whitespace-pre-wrap break-all text-text-primary", className)}
      >
        {children}
      </pre>
      <ScrollFade progress={fade.progress} surfaceClassName="from-background-secondary-default" />
    </div>
  );
}

/** One cell per test, filled when it passes: the agent's progress at a glance. */
export function TestMeter({ passed, total }: { passed: number; total: number }) {
  const done = passed === total;
  return (
    <span className="flex items-center gap-2" aria-label={`${passed} of ${total} tests passed`}>
      <span className="flex gap-0.5" aria-hidden>
        {Array.from({ length: total }, (_, i) => (
          <span
            key={i}
            className={cx("h-3 w-1.5 rounded-xs", i < passed ? (done ? "bg-status-lime-text" : "bg-text-primary") : "bg-foreground-icon-quaternary")}
          />
        ))}
      </span>
      <span className="font-mono text-caption-1-medium tabular-nums text-text-secondary">
        {passed}/{total}
      </span>
    </span>
  );
}
