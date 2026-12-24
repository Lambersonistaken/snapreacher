// The step timeline of one branch, with a detail pane and "fork from here".
import { useState } from "react";
import { RiCameraLensLine, RiCornerDownRightLine, RiGitBranchLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { api, shortUrl, type Step } from "@/api";
import { cx } from "@/utils/cx";
import { Empty, KindChip, MessageView, Ms, SourceChip, StatusChip, usePoll } from "./bits";

export function Timeline({ steps, onFork }: { steps: Step[] | undefined; onFork: (step: Step) => void }) {
  const [selected, setSelected] = useState<number | null>(null);
  if (!steps) return <Empty>Loading steps…</Empty>;
  if (!steps.length) return <Empty>No calls yet. Each outbound call the agent makes shows up here as a step, backed by a Point.</Empty>;
  const current = steps.find((s) => s.seq === selected) ?? steps[steps.length - 1]!;

  return (
    <div className="flex flex-col gap-4">
      <Table aria-label="Steps" size="sm" selectionMode="single" selectedKeys={[current.id]} onSelectionChange={(keys) => {
        if (keys === "all") return;
        const id = [...keys][0];
        const s = steps.find((x) => x.id === id);
        if (s) setSelected(s.seq);
      }}>
        <TableHeader>
          <TableColumn isRowHeader>#</TableColumn>
          <TableColumn>Call</TableColumn>
          <TableColumn>Answer</TableColumn>
          <TableColumn>Source</TableColumn>
          <TableColumn>Point hold</TableColumn>
          <TableColumn>Upstream</TableColumn>
          <TableColumn>{""}</TableColumn>
        </TableHeader>
        <TableBody items={steps}>
          {(s) => (
            <TableRow id={s.id} className={cx("cursor-pointer data-[selected]:bg-background-secondary-default", s.inherited_from && "text-text-tertiary [&_.font-mono]:opacity-70")}>
              <TableCell>
                <span className="flex items-center gap-1 font-mono tabular-nums text-text-secondary">
                  {s.inherited_from ? <RiCornerDownRightLine className="size-3.5 text-foreground-icon-tertiary" aria-label="inherited from the parent branch" /> : null}
                  {s.seq}
                </span>
              </TableCell>
              <TableCell>
                <span className="flex min-w-0 items-center gap-2">
                  <KindChip kind={s.kind} />
                  <span className="font-mono text-caption-1-medium text-text-tertiary">{s.method}</span>
                  <span className="truncate font-mono text-caption-1-regular text-text-primary" title={s.url}>
                    {shortUrl(s.url)}
                  </span>
                </span>
              </TableCell>
              <TableCell>
                <StatusChip status={s.response_status} />
              </TableCell>
              <TableCell>
                <span className="flex items-center gap-1.5">
                  <SourceChip source={s.response_source} />
                  {s.diverged ? (
                    <TooltipTrigger>
                      <button type="button" className="text-caption-1-semibold text-status-orange-text">diverged</button>
                      <Tooltip>The recording had no matching call here, so it went live.</Tooltip>
                    </TooltipTrigger>
                  ) : null}
                </span>
              </TableCell>
              <TableCell>
                {s.point_id ? (
                  <span className="flex items-center gap-1">
                    <RiCameraLensLine className="size-3.5 text-foreground-icon-tertiary" aria-label="Point captured" />
                    <Ms value={s.hold_ms} title="How long the call was held while the Point was captured" />
                  </span>
                ) : (
                  <span className="text-text-tertiary">no Point</span>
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
  const req = usePoll(() => api.artifact(step.request_artifact), 60_000, [step.request_artifact]);
  const res = usePoll(step.response_artifact ? () => api.artifact(step.response_artifact!) : null, 60_000, [step.response_artifact]);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <MessageView title={`Request #${step.seq}`} message={req.data} note="secrets redacted · headers don't count for replay matching" />
      {step.response_artifact ? (
        <MessageView title={`Answer #${step.seq}`} message={res.data} note={step.inherited_from ? `inherited from ${step.inherited_from}` : step.response_source ?? undefined} />
      ) : (
        <Empty>{step.status === "failed" ? `Failed: ${step.error}` : "Waiting for the answer…"}</Empty>
      )}
    </div>
  );
}
