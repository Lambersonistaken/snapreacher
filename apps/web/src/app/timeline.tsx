// The step list of one run: what the agent sent, what came back, and "restart from here".
import { useEffect, useState } from "react";
import { RiArrowGoBackLine, RiCornerDownRightLine, RiHistoryLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table";
import { Button as AriaButton } from "react-aria-components";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { api, shortUrl, type Step } from "@/api";
import { cx } from "@/utils/cx";
import { Empty, Hint, MessageView, Ms, SourceChip, StatusChip, TestMeter, usePoll } from "./bits";
import { gotLine, sentLine, testScore } from "./human";
import { asLlmTurn, LlmRequest, LlmResponse } from "./llm";

/** "Agent sent" and "Answer" in plain words; the raw method and URL for a call that is not a model call. */
function lines(s: Step): { sent: string; sub: string | null; got: string | null; mono: boolean; score: { passed: number; total: number } | null } {
  const t = s.summary?.turn;
  if (t) {
    const score = testScore(t);
    return { sent: score ? "Test results" : sentLine(t), sub: `turn ${t.turn}`, got: gotLine(t), mono: false, score };
  }
  return { sent: `${s.method} ${shortUrl(s.url)}`, sub: null, got: s.summary?.answer ?? null, mono: true, score: null };
}

export function Timeline({ steps, onFork }: { steps: Step[] | undefined; onFork: (step: Step) => void }) {
  const [selected, setSelected] = useState<number | null>(null);
  if (!steps) return <Empty>Loading steps…</Empty>;
  if (!steps.length) return <Empty>No calls yet. Each call the agent makes to the model shows up here as a step.</Empty>;
  const current = steps.find((s) => s.seq === selected) ?? steps[steps.length - 1]!;

  return (
    <div className="flex flex-col gap-3">
      <p className="flex items-center gap-2 text-body-2-regular text-text-secondary">
        <RiHistoryLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
        Each row is one call to the model. Before each call, the agent's whole computer was saved, so you can restart from any row.
      </p>
      <Table
        aria-label="Steps"
        size="sm"
        selectionMode="single"
        selectedKeys={[current.id]}
        onSelectionChange={(keys) => {
          if (keys === "all") return;
          const id = [...keys][0];
          const s = steps.find((x) => x.id === id);
          if (s) setSelected(s.seq);
        }}
      >
        <TableHeader>
          <TableColumn isRowHeader>#</TableColumn>
          <TableColumn>
            <Hint label="Agent sent">What the agent gave the model on this turn: the task, or the results of what the model asked for last time.</Hint>
          </TableColumn>
          <TableColumn>
            <Hint label="Answer">What the model decided to do next, or its final words.</Hint>
          </TableColumn>
          <TableColumn>
            <Hint label="Answer from">model: the real model answered. recording: played back from an earlier run. edited: an answer you wrote.</Hint>
          </TableColumn>
          <TableColumn>
            <Hint label="Timing">saved: time to save the whole computer before the call. model: how long the model took to answer.</Hint>
          </TableColumn>
          <TableColumn>{""}</TableColumn>
        </TableHeader>
        <TableBody items={steps}>
          {(s) => {
            const l = lines(s);
            return (
              <TableRow id={s.id} className={cx("cursor-pointer data-[selected]:bg-background-secondary-default", s.inherited_from && "text-text-tertiary")}>
                <TableCell>
                  <span className="flex items-center gap-1 font-mono tabular-nums text-text-secondary">
                    {s.inherited_from ? (
                      <TooltipTrigger>
                        <AriaButton aria-label="Happened before the restart" className="rounded outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">
                          <RiCornerDownRightLine className="size-3.5 text-foreground-icon-tertiary" />
                        </AriaButton>
                        <Tooltip>Happened before the restart. Copied from the run this one came from, not run again.</Tooltip>
                      </TooltipTrigger>
                    ) : null}
                    {s.seq}
                  </span>
                </TableCell>
                <TableCell>
                  <span className="flex min-w-0 max-w-64 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-3">
                      <span className={cx("truncate", l.mono ? "font-mono text-caption-1-regular text-text-secondary" : "text-body-2-regular")} title={l.sent}>
                        {l.sent}
                      </span>
                      {l.score ? <TestMeter {...l.score} /> : null}
                    </span>
                    {l.sub ? <span className="text-caption-1-regular text-text-tertiary">{l.sub}</span> : null}
                  </span>
                </TableCell>
                <TableCell>
                  <span className="flex min-w-0 max-w-80 items-center gap-2">
                    {/* only a failed call needs its status code */}
                    {s.response_status !== null && s.response_status >= 300 ? <StatusChip status={s.response_status} /> : null}
                    {l.got ? (
                      <span className={cx("truncate text-body-2-medium", s.inherited_from ? "text-text-tertiary" : "text-text-primary")} title={l.got}>
                        {l.got}
                      </span>
                    ) : (
                      <span className="text-body-2-regular text-text-tertiary">{s.response_artifact ? "—" : "waiting…"}</span>
                    )}
                  </span>
                </TableCell>
                <TableCell>
                  <span className="flex items-center gap-1.5">
                    <SourceChip source={s.response_source} />
                    {s.diverged ? (
                      <TooltipTrigger>
                        <AriaButton className="rounded text-caption-1-semibold text-status-orange-text outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">
                          new question
                        </AriaButton>
                        <Tooltip>The agent asked something the recording had no answer for, so the real model answered.</Tooltip>
                      </TooltipTrigger>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell>
                  <span className="flex flex-col whitespace-nowrap text-caption-1-regular text-text-tertiary">
                    <span className="flex gap-1 whitespace-nowrap">saved {s.point_id ? <Ms value={s.hold_ms} /> : "—"}</span>
                    {s.upstream_ms !== null ? (
                      <span className="flex gap-1 whitespace-nowrap">
                        model <Ms value={s.upstream_ms} />
                      </span>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell>
                  <Button
                    size="xs"
                    variant="secondary"
                    leadingIcon={RiArrowGoBackLine}
                    disabled={!s.point_id}
                    onClick={(e) => {
                      e.stopPropagation();
                      onFork(s);
                    }}
                  >
                    Restart here
                  </Button>
                </TableCell>
              </TableRow>
            );
          }}
        </TableBody>
      </Table>
      <StepDetail key={current.id} step={current} onFork={onFork} />
    </div>
  );
}

function StepDetail({ step, onFork }: { step: Step; onFork: (step: Step) => void }) {
  const [view, setView] = useState<"readable" | "raw">("readable");
  // artifacts never change: poll quickly until one has loaded (a live run's newest answer can lag
  // its step row for a moment), then rarely
  const [reqLoaded, setReqLoaded] = useState(false);
  const [resLoaded, setResLoaded] = useState(false);
  const req = usePoll(() => api.artifact(step.request_artifact), reqLoaded ? 60_000 : 2000, [step.request_artifact]);
  const res = usePoll(step.response_artifact ? () => api.artifact(step.response_artifact!) : null, resLoaded ? 60_000 : 2000, [step.response_artifact]);
  useEffect(() => setReqLoaded(req.data !== undefined), [req.data]);
  useEffect(() => setResLoaded(res.data !== undefined), [res.data]);
  const turn = step.kind === "llm" ? asLlmTurn(req.data, res.data) : null;
  const source = step.inherited_from ? "from before the restart" : (step.response_source ?? undefined);
  const pending = <Empty>{step.status === "failed" ? `Failed: ${step.error}` : step.response_artifact ? "Loading the answer…" : "Waiting for the answer…"}</Empty>;
  const answered = !!step.response_artifact && res.data !== undefined;

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-separator-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-headline-semibold text-text-primary">Step {step.seq}</h3>
        <div className="flex items-center gap-2">
          {turn ? (
            <SegmentedControl
              aria-label="How to show this step"
              selectedKeys={[view]}
              onSelectionChange={(keys) => {
                const k = [...keys][0];
                if (k) setView(k as "readable" | "raw");
              }}
            >
              <SegmentedControlItem id="readable">Readable</SegmentedControlItem>
              <SegmentedControlItem id="raw">Raw HTTP</SegmentedControlItem>
            </SegmentedControl>
          ) : null}
          <Button size="small" leadingIcon={RiArrowGoBackLine} disabled={!step.point_id} onClick={() => onFork(step)}>
            Restart from step {step.seq}
          </Button>
        </div>
      </div>
      {turn && view === "readable" ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <LlmRequest req={turn.req} />
          {answered ? <LlmResponse res={turn.res} note={source} /> : pending}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <MessageView title={`Request #${step.seq}`} message={req.data} note="secrets redacted" />
          {answered ? <MessageView title={`Answer #${step.seq}`} message={res.data} note={source} /> : pending}
        </div>
      )}
    </div>
  );
}
