// The step timeline of one branch, with a detail pane and "fork from here".
import { useState } from "react";
import { RiCameraLensLine, RiCornerDownRightLine, RiGitBranchLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table";
import { Button as AriaButton } from "react-aria-components";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { api, shortUrl, type Step } from "@/api";
import { cx } from "@/utils/cx";
import { Empty, Hint, KindChip, MessageView, Ms, SourceChip, StatusChip, usePoll } from "./bits";
import { asLlmTurn, LlmRequest, LlmResponse } from "./llm";

export function Timeline({ steps, onFork }: { steps: Step[] | undefined; onFork: (step: Step) => void }) {
  const [selected, setSelected] = useState<number | null>(null);
  if (!steps) return <Empty>Loading steps…</Empty>;
  if (!steps.length)
    return <Empty>No calls yet. Each call the agent makes to the outside world shows up here as a step, with a Point captured while it was held.</Empty>;
  const current = steps.find((s) => s.seq === selected) ?? steps[steps.length - 1]!;

  return (
    <div className="flex flex-col gap-4">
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
            <Hint label="Request">What the agent sent out. For a model call: which turn, and which tool results it carried.</Hint>
          </TableColumn>
          <TableColumn>
            <Hint label="Response">What came back. For a model call: the tools it chose, or its final words.</Hint>
          </TableColumn>
          <TableColumn>
            <Hint label="Source">live: the real API. replayed: from an earlier run. edited: written by you when forking.</Hint>
          </TableColumn>
          <TableColumn>
            <Hint label="Snapshot">Time to snapshot the whole machine (a Virtax Point) while this call waited. You can fork from it.</Hint>
          </TableColumn>
          <TableColumn>
            <Hint label="Latency">How long the real API took. Empty for replayed or edited answers.</Hint>
          </TableColumn>
          <TableColumn>{""}</TableColumn>
        </TableHeader>
        <TableBody items={steps}>
          {(s) => (
            <TableRow id={s.id} className={cx("cursor-pointer data-[selected]:bg-background-secondary-default", s.inherited_from && "text-text-tertiary [&_.font-mono]:opacity-70")}>
              <TableCell>
                <span className="flex items-center gap-1 font-mono tabular-nums text-text-secondary">
                  {s.inherited_from ? (
                    <TooltipTrigger>
                      <AriaButton aria-label="Inherited step" className="rounded outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">
                        <RiCornerDownRightLine className="size-3.5 text-foreground-icon-tertiary" />
                      </AriaButton>
                      <Tooltip>From before the fork, copied from the parent run.</Tooltip>
                    </TooltipTrigger>
                  ) : null}
                  {s.seq}
                </span>
              </TableCell>
              <TableCell>
                <span className="flex min-w-0 max-w-[18rem] flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-2">
                    <KindChip kind={s.kind} />
                    <span className="font-mono text-caption-1-medium text-text-tertiary">{s.method}</span>
                    <span className="truncate font-mono text-caption-1-regular text-text-secondary" title={s.url}>
                      {shortUrl(s.url)}
                    </span>
                  </span>
                  {s.summary?.ask ? <span className="truncate text-caption-1-regular text-text-tertiary">{s.summary.ask}</span> : null}
                </span>
              </TableCell>
              <TableCell>
                <span className="flex min-w-0 max-w-[20rem] items-center gap-2">
                  <StatusChip status={s.response_status} />
                  {s.summary?.answer ? (
                    <span className="truncate text-body-2-regular text-text-primary" title={s.summary.answer}>
                      {s.summary.answer}
                    </span>
                  ) : null}
                </span>
              </TableCell>
              <TableCell>
                <span className="flex items-center gap-1.5">
                  <SourceChip source={s.response_source} />
                  {s.diverged ? (
                    <TooltipTrigger>
                      <AriaButton className="rounded text-caption-1-semibold text-status-orange-text outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">
                        diverged
                      </AriaButton>
                      <Tooltip>The agent asked something new here, so the recording had no answer and the call went live.</Tooltip>
                    </TooltipTrigger>
                  ) : null}
                </span>
              </TableCell>
              <TableCell>
                {s.point_id ? (
                  <span className="flex items-center gap-1">
                    <RiCameraLensLine className="size-3.5 text-foreground-icon-tertiary" aria-label="Point captured" />
                    <Ms value={s.hold_ms} />
                  </span>
                ) : (
                  <span className="text-text-tertiary">—</span>
                )}
              </TableCell>
              <TableCell>
                <Ms value={s.upstream_ms} />
              </TableCell>
              <TableCell>
                <Button
                  size="xs"
                  variant="ghost"
                  leadingIcon={RiGitBranchLine}
                  disabled={!s.point_id}
                  onClick={(e) => {
                    e.stopPropagation();
                    onFork(s);
                  }}
                >
                  Fork
                </Button>
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      <StepDetail step={current} />
    </div>
  );
}

function StepDetail({ step }: { step: Step }) {
  const [view, setView] = useState<"readable" | "raw">("readable");
  const req = usePoll(() => api.artifact(step.request_artifact), 60_000, [step.request_artifact]);
  const res = usePoll(step.response_artifact ? () => api.artifact(step.response_artifact!) : null, 60_000, [step.response_artifact]);
  const turn = step.kind === "llm" ? asLlmTurn(req.data, res.data) : null;
  const source = step.inherited_from ? `inherited from ${step.inherited_from}` : (step.response_source ?? undefined);
  const pending = <Empty>{step.status === "failed" ? `Failed: ${step.error}` : "Waiting for the answer…"}</Empty>;

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-separator-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-headline-semibold text-text-primary">Step #{step.seq}</h3>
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
            <SegmentedControlItem id="raw">Raw</SegmentedControlItem>
          </SegmentedControl>
        ) : null}
      </div>
      {turn && view === "readable" ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <LlmRequest req={turn.req} />
          {step.response_artifact ? <LlmResponse res={turn.res} note={source} /> : pending}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <MessageView title={`Request #${step.seq}`} message={req.data} note="secrets redacted" />
          {step.response_artifact ? <MessageView title={`Answer #${step.seq}`} message={res.data} note={source} /> : pending}
        </div>
      )}
    </div>
  );
}
