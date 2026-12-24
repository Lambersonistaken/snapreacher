// Fork dialog, branch diff and clone-safety panel.
import { useEffect, useState } from "react";
import { RiGitBranchLine } from "@remixicon/react";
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
        icon={RiGitBranchLine}
        title={`Fork at step #${step.seq}`}
        description={`A new machine starts from the Point captured while call #${step.seq} (${step.method} ${shortUrl(step.url)}) was held: same files, same memory, same conversation. The agent wakes up still waiting for this answer. Choose what it gets.`}
      />
      <ModalBody className="flex flex-col gap-4">
        <SegmentedControl
          aria-label="Answer for the forked call"
          selectedKeys={[answer]}
          onSelectionChange={(keys) => {
            const k = [...keys][0];
            if (k) setAnswer(k as Answer);
          }}
        >
          <SegmentedControlItem id="live">{step.kind === "llm" ? "Ask again" : "Call it live"}</SegmentedControlItem>
          <SegmentedControlItem id="recorded">Same answer</SegmentedControlItem>
          <SegmentedControlItem id="edited">Edit the answer</SegmentedControlItem>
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
                  ? "Starts from the recorded answer. Change what the model said, or a tool call's name or input, and the agent acts on your version. Calls after this one go live."
                  : "Starts from the recorded answer. Sent as JSON when it parses as JSON. Calls after this one go live."
              }
            />
          </div>
        ) : (
          <p className="text-body-2-regular text-text-secondary">
            {answer === "recorded"
              ? `Call #${step.seq} gets the same answer again, and so does every later call that asks exactly what it asked before (method, URL and body). The first one that differs goes live and is marked diverged: that shows where the agent does something the answers don't explain.`
              : step.kind === "llm"
                ? `Claude is asked call #${step.seq} again, from this exact moment, and every call after it goes live too. You get a new attempt from here (a new rollout) to compare with the original. Live calls are billed to the host's API key.`
                : `Call #${step.seq} and everything after it go to the real upstream again.`}
          </p>
        )}
        {error ? <p className="text-body-2-medium text-text-error-primary">{error}</p> : null}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button leadingIcon={RiGitBranchLine} onClick={submit} disabled={busy}>
          {busy ? "Forking…" : "Fork"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

const VERDICT: Record<string, { label: string; color: "lime" | "orange" | "rose" | "soft" | "purple" }> = {
  same: { label: "same", color: "soft" },
  request: { label: "request differs", color: "rose" },
  response: { label: "answer differs", color: "orange" },
  "only-a": { label: "only in A", color: "purple" },
  "only-b": { label: "only in B", color: "purple" },
};

/** Line two branches up step by step and show where they part. */
export function DiffView({ branch, branches }: { branch: Branch; branches: Branch[] }) {
  const others = branches.filter((b) => b.id !== branch.id);
  const [other, setOther] = useState<string | null>(branch.parent_branch_id ?? others[0]?.id ?? null);
  useEffect(() => setOther(branch.parent_branch_id ?? others[0]?.id ?? null), [branch.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const diff = usePoll(other ? () => api.diff(other, branch.id) : null, 3000, [other, branch.id]);
  if (!others.length) return <Empty>This run has one branch. Fork a step or replay the run to compare.</Empty>;
  const label = (id: string) => {
    const b = branches.find((x) => x.id === id);
    return b ? `${branchLabel(b)} · ${b.id}` : id;
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-4xl text-body-2-regular text-text-secondary">
        Step #1 of branch A sits next to step #1 of branch B, and so on. <span className="text-text-primary">request differs</span> means the agent asked
        something else; <span className="text-text-primary">answer differs</span> means it asked the same thing and got a different answer. The first such row is
        where the two stories part.
      </p>
      <div className="flex flex-wrap items-end gap-4">
        <Select label="A (compare with)" selectedKey={other} onSelectionChange={(k) => setOther(String(k))} className="min-w-72">
          {others.map((b) => (
            <SelectItem key={b.id} id={b.id}>
              {label(b.id)}
            </SelectItem>
          ))}
        </Select>
        <div className="flex flex-col gap-1">
          <span className="text-caption-1-medium text-text-tertiary">B (this branch)</span>
          <span className="text-body-2-medium text-text-primary">{label(branch.id)}</span>
        </div>
        {diff.data ? (
          <div className="ms-auto text-body-medium text-text-primary">
            {diff.data.firstDivergence === null ? "No divergence: the branches made the same calls and got the same answers." : `They part at step #${diff.data.firstDivergence}.`}
          </div>
        ) : null}
      </div>
      {!diff.data ? (
        <Empty>{diff.error ?? "Comparing…"}</Empty>
      ) : (
        <Table aria-label="Branch diff" size="sm">
          <TableHeader>
            <TableColumn isRowHeader>#</TableColumn>
            <TableColumn>A</TableColumn>
            <TableColumn>B</TableColumn>
            <TableColumn>Verdict</TableColumn>
            <TableColumn>What differs</TableColumn>
          </TableHeader>
          <TableBody items={diff.data.rows.map((r) => ({ ...r, id: r.seq }))}>
            {(r) => (
              <TableRow id={r.seq} className={cx(r.seq === diff.data!.firstDivergence && "bg-background-secondary-default")}>
                <TableCell>
                  <span className="font-mono tabular-nums text-text-secondary">{r.seq}</span>
                </TableCell>
                <TableCell>{r.a ? <Side v={r.a} /> : <span className="text-text-tertiary">—</span>}</TableCell>
                <TableCell>{r.b ? <Side v={r.b} /> : <span className="text-text-tertiary">—</span>}</TableCell>
                <TableCell>
                  <Chip variant="subtle" color={VERDICT[r.verdict]!.color}>
                    {VERDICT[r.verdict]!.label}
                  </Chip>
                </TableCell>
                <TableCell>
                  <span className="flex flex-col gap-0.5 font-mono text-caption-1-regular">
                    {[...r.requestPaths.map((p) => `request ${p}`), ...r.responsePaths.map((p) => `answer ${p}`)].map((p) => (
                      <span key={p} className="text-text-primary">
                        {p}
                      </span>
                    ))}
                    {r.headerPaths.length ? <span className="text-text-tertiary">{r.headerPaths.length} header(s) differ (ignored)</span> : null}
                  </span>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

function Side({ v }: { v: { method: string; url: string; status: number | null; source: Step["response_source"]; diverged: boolean } }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <StatusChip status={v.status} />
      <SourceChip source={v.source} />
      <span className="truncate font-mono text-caption-1-regular text-text-secondary" title={v.url}>
        {v.method} {shortUrl(v.url)}
      </span>
    </span>
  );
}

/** What clone safety did each time this branch woke up as a clone. */
export function ClonePanel({ branchId }: { branchId: string }) {
  const ev = usePoll(() => api.clones(branchId), 3000, [branchId]);
  if (!ev.data) return <Empty>{ev.error ?? "Loading…"}</Empty>;
  if (!ev.data.length) return <Empty>This branch never woke up as a clone.</Empty>;
  return (
    <div className="flex flex-col gap-3">
      <p className="max-w-3xl text-body-2-regular text-text-secondary">
        A fork copies process memory, RNG state included. Before the clone's pending call is answered, guestd mixes host entropy into the kernel, steps the
        clock if it is off, and waits for every agent process to acknowledge the clone. The agent's runtimes draw randomness from the kernel, so sibling forks
        never repeat each other.
      </p>
      <Table aria-label="Clone events" size="sm">
        <TableHeader>
          <TableColumn isRowHeader>
            <Hint label="Generation">How many times this branch's line has been cloned: 0 is the original machine, 1 its first fork, and so on.</Hint>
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
            <Hint label="Clone safety">off means a stock run, kept for the evaluation: forks of it repeat each other's random values.</Hint>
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
