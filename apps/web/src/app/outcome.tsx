// How a branch's agent ended: its /opt/agent/result.json, read from the branch's own machine.
import { Chip } from "@/components/base/badges/chip";
import { api, type Branch } from "@/api";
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
  if (file.error) return <p className="text-body-2-regular text-text-tertiary">The machine can't be read ({file.error}).</p>;
  if (!file.data) return null;
  if (!r)
    return (
      <div className="flex items-center gap-2 text-body-2-regular text-text-secondary">
        <Chip variant="subtle" color="blue">
          running
        </Chip>
        Agent still working…
      </div>
    );
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2 text-body-2-regular text-text-secondary">
        <Chip variant="subtle" color={r.ok ? "lime" : "rose"}>
          {r.ok ? "succeeded" : "failed"}
        </Chip>
        {r.tests ? <Tests text={r.tests} /> : null}
        {r.turns !== undefined ? <span>· {r.turns} model turn{r.turns === 1 ? "" : "s"}</span> : null}
        {r.changed?.length ? (
          <span>
            · changed <span className="font-mono text-caption-1-regular">{r.changed.join(", ")}</span>
          </span>
        ) : null}
      </div>
      {r.summary ? <p className="max-w-4xl text-body-2-regular text-text-primary">“{r.summary}”</p> : null}
      {r.error ? <p className="max-w-4xl font-mono text-caption-1-regular text-text-error-primary">{r.error}</p> : null}
    </div>
  );
}

/** "9/9 passed" as the meter the steps use; any other wording as text. */
function Tests({ text }: { text: string }) {
  const m = text.match(/(\d+)\s*\/\s*(\d+)\s+passed/);
  const passed = Number(m?.[1]);
  const total = Number(m?.[2]);
  return m && total > 0 && total <= 40 && passed <= total ? <TestMeter passed={passed} total={total} /> : <span>tests: {text}</span>;
}
