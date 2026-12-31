// How a branch's agent ended: its /opt/agent/result.json, read from the branch's own machine,
// shown as a row of small cards.
import type { ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";
import { Chip } from "@/components/base/badges/chip";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { api, policyOf, type Branch } from "@/api";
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

/** The agent's result.json on a branch's machine; null while the agent still works. */
function useResult(branch: Branch) {
  const file = usePoll(branch.machine_id ? () => api.file(branch.machine_id!, "/opt/agent/result.json") : null, 4000, [branch.machine_id]);
  let r: Result | null = null;
  try {
    r = file.data?.content ? (JSON.parse(file.data.content) as Result) : null;
  } catch {
    r = null;
  }
  return { file, r };
}

export function Outcome({ branch }: { branch: Branch }) {
  const { file, r } = useResult(branch);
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

/**
 * Restarts of the same step side by side: when a step was restarted several times (copies), one
 * small card per copy with how it ended, so the different paths read at a glance.
 */
export function Siblings({ branch, branches, onSelect }: { branch: Branch; branches: Branch[]; onSelect: (id: string) => void }) {
  if (!branch.parent_branch_id || !branch.fork_seq) return null;
  // copies started together: same step, same kind of answer, created within a few seconds of each other
  // (a later restart of the same step is its own run of copies, not one more of these)
  const mode = policyOf(branch).mode;
  const group = branches.filter(
    (b) =>
      b.parent_branch_id === branch.parent_branch_id &&
      b.fork_seq === branch.fork_seq &&
      policyOf(b).mode === mode &&
      Math.abs(b.created_at - branch.created_at) < 15_000,
  );
  if (group.length < 2) return null;
  return (
    <section aria-label="Copies of this restart" className="flex flex-col gap-2">
      <span className="text-caption-1-regular text-text-tertiary">
        {group.length} copies restarted from step {branch.fork_seq}, each on its own machine
      </span>
      <div className="flex flex-wrap gap-2">
        {group.map((b, i) => (
          <Copy key={b.id} n={i + 1} branch={b} selected={b.id === branch.id} onSelect={() => onSelect(b.id)} />
        ))}
      </div>
    </section>
  );
}

function Copy({ n, branch, selected, onSelect }: { n: number; branch: Branch; selected: boolean; onSelect: () => void }) {
  const { r } = useResult(branch);
  const m = r?.tests?.match(/(\d+)\s*\/\s*(\d+)\s+passed/);
  return (
    <AriaButton
      onPress={onSelect}
      className={cx(
        "flex min-w-40 flex-col gap-1.5 rounded-xl border px-3 py-2 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-border-focus-ring",
        selected ? "border-text-primary bg-background-secondary-default" : "border-border-button-default hover:bg-background-primary-hover",
      )}
    >
      <span className="flex items-center justify-between gap-3">
        <span className="text-body-2-semibold text-text-primary">Copy {n}</span>
        {r ? (
          <Chip variant="subtle" color={r.ok ? "lime" : "rose"}>
            {r.ok ? "succeeded" : "failed"}
          </Chip>
        ) : (
          <Chip variant="subtle" color="blue">
            running
          </Chip>
        )}
      </span>
      <span className="flex items-center gap-2 text-caption-1-regular text-text-secondary">
        {m ? <TestMeter passed={Number(m[1])} total={Number(m[2])} /> : null}
        {r?.turns !== undefined ? <span>{r.turns} calls</span> : null}
      </span>
    </AriaButton>
  );
}
