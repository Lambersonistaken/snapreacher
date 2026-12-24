// How a branch's agent ended: its /opt/agent/result.json, read from the branch's own machine,
// shown as a row of small cards.
import type { ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";
import { Chip } from "@/components/base/badges/chip";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { api, type Branch } from "@/api";
import { cx } from "@/utils/cx";
import { TestMeter, usePoll } from "./bits";

interface Result {
  ok?: boolean;
  tests?: string;
  turns?: number;
  changed?: string[];
  summary?: string;
  error?: string;
}

export function Outcome({ branch }: { branch: Branch }) {
  const file = usePoll(branch.machine_id ? () => api.file(branch.machine_id!, "/opt/agent/result.json") : null, 4000, [branch.machine_id]);
  let r: Result | null = null;
  try {
    r = file.data?.content ? (JSON.parse(file.data.content) as Result) : null;
  } catch {
    r = null;
  }
  if (file.error) return <p className="text-body-2-regular text-text-tertiary">The machine can't be read ({file.error})</p>;
  if (!file.data) return null;
  if (!r)
    return (
      <div className="flex">
        <Card label="Result">
          <Chip variant="subtle" color="blue">
            running
          </Chip>
        </Card>
      </div>
    );
  const note = r.summary ?? r.error;
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(4,max-content)_minmax(0,1fr)]">
      <Card label="Result">
        <Chip variant="subtle" color={r.ok ? "lime" : "rose"}>
          {r.ok ? "succeeded" : "failed"}
        </Chip>
      </Card>
      {r.tests ? (
        <Card label="Tests">
          <Tests text={r.tests} />
        </Card>
      ) : null}
      {r.turns !== undefined ? (
        <Card label="Model calls">
          <Figure>{r.turns}</Figure>
        </Card>
      ) : null}
      {r.changed ? (
        <Card label="Files changed">
          {r.changed.length ? (
            <TooltipTrigger>
              <AriaButton className="rounded text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">
                <Figure>{r.changed.length}</Figure>
              </AriaButton>
              <Tooltip className="font-mono">{r.changed.join(", ")}</Tooltip>
            </TooltipTrigger>
          ) : (
            <Figure>0</Figure>
          )}
        </Card>
      ) : null}
      {note ? (
        <Card label={r.summary ? "Agent's last words" : "Error"} className="sm:col-span-2 lg:col-span-1">
          <p
            title={note}
            className={cx("line-clamp-2", r.summary ? "text-body-2-regular text-text-primary" : "font-mono text-caption-1-regular text-text-error-primary")}
          >
            {note}
          </p>
        </Card>
      ) : null}
    </div>
  );
}

function Card({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cx("flex min-w-32 flex-col gap-2 rounded-2xl border border-border-button-default px-4 py-3", className)}>
      <span className="text-caption-1-regular text-text-tertiary">{label}</span>
      <div className="flex min-h-6 items-center">{children}</div>
    </div>
  );
}

function Figure({ children }: { children: ReactNode }) {
  return <span className="text-headline-semibold tabular-nums text-text-primary">{children}</span>;
}

/** "9/9 passed" as the meter the steps use; any other wording as text. */
function Tests({ text }: { text: string }) {
  const m = text.match(/(\d+)\s*\/\s*(\d+)\s+passed/);
  const passed = Number(m?.[1]);
  const total = Number(m?.[2]);
  return m && total > 0 && total <= 40 && passed <= total ? (
    <TestMeter passed={passed} total={total} />
  ) : (
    <span className="text-body-2-regular text-text-secondary">{text}</span>
  );
}
