// Fork dialog, branch diff and clone-safety panel.
import { useEffect, useState } from "react";
import { RiArrowGoBackLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Select, SelectItem } from "@/components/base/select/select";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table";
import { Input } from "@/components/base/input/input";
import { Textarea } from "@/components/base/textarea/textarea";
import { api, bodyText, branchLabel, shortUrl, toB64, type Branch, type CloneEvent, type Policy, type Step } from "@/api";
import { cx } from "@/utils/cx";
import { Empty, Hint, Ms, SourceChip, StatusChip, usePoll } from "./bits";

type Answer = "recorded" | "live" | "edited";

/** Fork step `step` of `branch` into a new live machine. */
export function ForkDialog({ branch, step, onClose, onForked }: { branch: Branch; step: Step | null; onClose: () => void; onForked: (branchId: string) => void }) {
  // a model call is most often asked again (a new attempt from the same moment); a tool call, edited
  const [answer, setAnswer] = useState<Answer>(step?.kind === "llm" ? "live" : "edited");
  const [status, setStatus] = useState("200");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // the Point lives on the branch that recorded the step (an inherited step belongs to the parent)
  const source = step?.inherited_from ?? branch.id;

  useEffect(() => {
    if (!step?.response_artifact) return;
    setError(null);
    setLoading(true);
    let alive = true;
    void api
      .artifact(step.response_artifact)
      .then((m) => {
        if (!alive) return;
        setStatus(String(m.status ?? 200));
        setBody(bodyText(m.bodyB64).text);
      })
      .catch((e) => alive && setError(`Could not load the recorded answer: ${(e as Error).message}`))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [step?.id, step?.response_artifact]);

  if (!step) return null;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      let policy: Policy;
      if (answer === "live") policy = { mode: "live" };
      else if (answer === "recorded") policy = { mode: "recorded", parentBranchId: source };
      else {
        const code = Number(status);
        if (!Number.isInteger(code) || code < 100 || code > 599) throw new Error("Status must be a number between 100 and 599.");
        let ctype = "text/plain";
        try {
          JSON.parse(body);
          ctype = "application/json";
        } catch {
          /* plain text */
        }
        policy = { mode: "edited", parentBranchId: source, then: "live", edits: { [String(step.seq)]: { status: code, headers: { "content-type": ctype }, bodyB64: toB64(body) } } };
      }
      const r = await api.fork(source, step.seq, policy);
      onForked(r.branchId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onOpenChange={(open) => !open && onClose()} size="lg">
      <ModalHeader
        icon={RiArrowGoBackLine}
        title={`Restart from step ${step.seq}`}
        description={
          step.kind === "llm"
            ? "A copy of the agent's computer starts at the exact moment of this call, files and all. The original run stays as it is. What should the model answer this time?"
            : `A copy of the agent's computer starts at the exact moment of this call (${shortUrl(step.url)}). The original run stays as it is. What should come back?`
        }
      />
      <ModalBody className="flex flex-col gap-4">
        <SegmentedControl
          aria-label="Answer for the restarted call"
          selectedKeys={[answer]}
          onSelectionChange={(keys) => {
            const k = [...keys][0];
            if (k) setAnswer(k as Answer);
          }}
        >
          <SegmentedControlItem id="live">{step.kind === "llm" ? "Ask the model again" : "Call it again"}</SegmentedControlItem>
          <SegmentedControlItem id="recorded">Same answer</SegmentedControlItem>
          <SegmentedControlItem id="edited">Write the answer</SegmentedControlItem>
        </SegmentedControl>
        {answer === "edited" ? (
          <div className="flex flex-col gap-3">
            <Input label="Status" value={status} onChange={setStatus} inputMode="numeric" className="max-w-40" inputDir="ltr" />
            <Textarea
              label="Body"
              value={body}
              onChange={setBody}
              rows={10}
              maxRows={18}
              autoResize
              isDisabled={loading}
              placeholder={loading ? "Loading the recorded answer…" : "(empty body)"}
              fieldClassName="font-mono"
              hint={
                step.kind === "llm"
                  ? "This is the model's answer as it was recorded. Change what it says or which tool it calls; the agent continues from your version, and later calls go to the real model."
                  : "Starts from the recorded answer. Later calls go live."
              }
            />
          </div>
        ) : (
          <p className="text-body-2-regular text-text-secondary">
            {answer === "recorded"
              ? "The model's recorded answer is given again, and so are the later ones, until the agent does something different. Useful to check the run is repeatable. Costs nothing."
              : step.kind === "llm"
                ? "The real model is asked the same question again, from the same moment. It may decide differently, so you get a second attempt to compare with the first. Uses your API key."
                : "This call and the ones after it go to the real API again."}
          </p>
        )}
        {error ? <p className="text-body-2-medium text-text-error-primary">{error}</p> : null}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button leadingIcon={RiArrowGoBackLine} onClick={submit} disabled={busy}>
          {busy ? "Restarting…" : "Restart"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

const VERDICT: Record<string, { label: string; color: "lime" | "orange" | "rose" | "soft" | "purple" }> = {
  same: { label: "same", color: "soft" },
  request: { label: "asked differently", color: "rose" },
  response: { label: "answered differently", color: "orange" },
  "only-a": { label: "only in the other", color: "purple" },
  "only-b": { label: "only in this run", color: "purple" },
};

/** Line two branches up step by step and show where they part. */
export function DiffView({ branch, branches }: { branch: Branch; branches: Branch[] }) {
  const others = branches.filter((b) => b.id !== branch.id);
  const [other, setOther] = useState<string | null>(branch.parent_branch_id ?? others[0]?.id ?? null);
  useEffect(() => setOther(branch.parent_branch_id ?? others[0]?.id ?? null), [branch.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const diff = usePoll(other ? () => api.diff(other, branch.id) : null, 3000, [other, branch.id]);
  // the one-line summaries say what each side did, which the URL alone does not
  const otherSteps = usePoll(other ? () => api.steps(other) : null, 3000, [other]);
  const thisSteps = usePoll(() => api.steps(branch.id), 3000, [branch.id]);
  const said = (list: Step[] | undefined, seq: number) => list?.find((x) => x.seq === seq)?.summary?.answer ?? null;
  if (!others.length) return <Empty>Nothing to compare yet. Restart from a step, or replay the run, first.</Empty>;
  const label = (id: string) => {
    const b = branches.find((x) => x.id === id);
    return b ? branchLabel(b) : id;
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-4">
        <Select label="Compare with" selectedKey={other} onSelectionChange={(k) => setOther(String(k))} className="min-w-72">
          {others.map((b) => (
            <SelectItem key={b.id} id={b.id}>
              {label(b.id)}
            </SelectItem>
          ))}
        </Select>
        <div className="flex flex-col gap-1">
          <span className="text-caption-1-medium text-text-tertiary">This run</span>
          <span className="text-body-2-medium text-text-primary">{label(branch.id)}</span>
        </div>
        {diff.data ? (
          <div className="ms-auto text-body-medium text-text-primary">
            {diff.data.firstDivergence === null ? "Identical: same calls, same answers." : `They split at step ${diff.data.firstDivergence}.`}
          </div>
        ) : null}
      </div>
      {!diff.data ? (
        <Empty>{diff.error ?? "Comparing…"}</Empty>
      ) : (
        <Table aria-label="Branch diff" size="sm">
          <TableHeader>
            <TableColumn isRowHeader>#</TableColumn>
            <TableColumn>Other run</TableColumn>
            <TableColumn>This run</TableColumn>
            <TableColumn>Result</TableColumn>
            <TableColumn>Where</TableColumn>
          </TableHeader>
          <TableBody items={diff.data.rows.map((r) => ({ ...r, id: r.seq }))}>
            {(r) => (
              <TableRow id={r.seq} className={cx(r.seq === diff.data!.firstDivergence && "bg-background-secondary-default")}>
                <TableCell>
                  <span className="font-mono tabular-nums text-text-secondary">{r.seq}</span>
                </TableCell>
                <TableCell>{r.a ? <Side v={r.a} said={said(otherSteps.data, r.seq)} /> : <span className="text-text-tertiary">—</span>}</TableCell>
                <TableCell>{r.b ? <Side v={r.b} said={said(thisSteps.data, r.seq)} /> : <span className="text-text-tertiary">—</span>}</TableCell>
                <TableCell>
                  <Chip variant="subtle" color={VERDICT[r.verdict]!.color}>
                    {VERDICT[r.verdict]!.label}
                  </Chip>
                </TableCell>
                <TableCell>
                  <Where r={r} />
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

function Side({ v, said }: { v: { method: string; url: string; status: number | null; source: Step["response_source"]; diverged: boolean }; said: string | null }) {
  return (
    <span className="flex min-w-0 max-w-72 items-center gap-1.5">
      <StatusChip status={v.status} />
      <SourceChip source={v.source} />
      {said ? (
        <span className="truncate text-caption-1-regular text-text-primary" title={said}>
          {said}
        </span>
      ) : (
        <span className="truncate font-mono text-caption-1-regular text-text-secondary" title={v.url}>
          {v.method} {shortUrl(v.url)}
        </span>
      )}
    </span>
  );
}

/** The first two changed JSON paths, then a count; the full list is in the tooltip. */
function Where({ r }: { r: { requestPaths: string[]; responsePaths: string[]; headerPaths: string[] } }) {
  const all = [...r.requestPaths.map((p) => `request ${p}`), ...r.responsePaths.map((p) => `answer ${p}`)];
  if (!all.length) return r.headerPaths.length ? <span className="text-caption-1-regular text-text-tertiary">headers only (ignored)</span> : null;
  return (
    <span className="flex max-w-56 flex-col gap-0.5 font-mono text-caption-1-regular" title={all.join("\n")}>
      {all.slice(0, 2).map((p) => (
        <span key={p} className="truncate text-text-primary">
          {p}
        </span>
      ))}
      {all.length > 2 ? <span className="text-text-tertiary">+{all.length - 2} more</span> : null}
    </span>
  );
}

/** What clone safety did each time this branch woke up as a clone. */
export function ClonePanel({ branchId }: { branchId: string }) {
  const ev = usePoll(() => api.clones(branchId), 3000, [branchId]);
  if (!ev.data) return <Empty>{ev.error ?? "Loading…"}</Empty>;
  if (!ev.data.length) return <Empty>Nothing to show: this is an original run, not a restart.</Empty>;
  return (
    <div className="flex flex-col gap-3">
      <p className="max-w-3xl text-body-2-regular text-text-secondary">
        A restart copies the computer's memory, including the state programs use to make random numbers. Without a fix, two restarts would produce the same "random" ids and keys. Before each copy continues, Snapreacher gives every program fresh randomness.
      </p>
      <Table aria-label="Clone events" size="sm">
        <TableHeader>
          <TableColumn isRowHeader>
            <Hint label="Generation">How many copies deep this run is: 0 is the original computer, 1 a copy of it, 2 a copy of a copy.</Hint>
          </TableColumn>
          <TableColumn>
            <Hint label="Was">The branch the machine belonged to before it woke up as a clone.</Hint>
          </TableColumn>
          <TableColumn>
            <Hint label="Resent">The calls that were in flight when the Point was captured. The clone sends them again, under this branch's answers.</Hint>
          </TableColumn>
          <TableColumn>
            <Hint label="Clock skew">How far the clone's clock was off when it woke. Above 250 ms, guestd steps it to the host's time.</Hint>
          </TableColumn>
          <TableColumn>
            <Hint label="Processes acked">Agent processes that drew fresh randomness after the clone, out of those that asked to be told. All must answer before the call goes on.</Hint>
          </TableColumn>
          <TableColumn>
            <Hint label="Before resend">Time from waking up to sending the pending call again: entropy, clock and every process's acknowledgement.</Hint>
          </TableColumn>
          <TableColumn>
            <Hint label="Clone safety">off means the fix was turned off on purpose (for the measurements): copies of that run repeat each other's random values.</Hint>
          </TableColumn>
        </TableHeader>
        <TableBody items={ev.data}>
          {(e: CloneEvent) => (
            <TableRow id={e.id}>
              <TableCell>
                <span className="font-mono tabular-nums">{e.generation}</span>
              </TableCell>
              <TableCell>
                <span className="font-mono text-caption-1-regular text-text-secondary">{e.from_branch_id ?? "—"}</span>
              </TableCell>
              <TableCell>
                <span className="font-mono text-caption-1-regular">{(JSON.parse(e.resent_seqs_json) as number[]).map((s) => `#${s}`).join(", ") || "—"}</span>
              </TableCell>
              <TableCell>
                {e.report ? (
                  <span className="flex items-center gap-1.5">
                    <Ms value={e.report.clockSkewMs} />
                    {e.report.clockStepped ? <Chip variant="caption" color="yellow">stepped</Chip> : null}
                  </span>
                ) : (
                  "—"
                )}
              </TableCell>
              <TableCell>{e.report ? <span className="font-mono tabular-nums">{e.report.acked}/{e.report.subscribers}</span> : "—"}</TableCell>
              <TableCell>{e.report ? <Ms value={e.report.ms} /> : "—"}</TableCell>
              <TableCell>
                {e.report ? (
                  <Chip variant="subtle" color={e.report.enabled ? "lime" : "rose"}>
                    {e.report.enabled ? "on" : "off (stock run)"}
                  </Chip>
                ) : (
                  <span className="text-text-tertiary">no report</span>
                )}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
