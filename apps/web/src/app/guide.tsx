// "How to read this page": the three ideas behind the UI, and what each chip means.
import { RiArrowLeftRightLine, RiCameraLensLine, RiCornerDownRightLine, RiGitBranchLine } from "@remixicon/react";
import { CloseButton } from "@/components/base/buttons/close-button";
import { Chip } from "@/components/base/badges/chip";
import { SourceChip } from "./bits";

const IDEAS = [
  {
    icon: RiCameraLensLine,
    title: "1 · Every call is a step",
    text: "The agent runs inside a Virtax machine. Each call it makes to the outside world (to Claude, or to any API) is one step. While the call is held, Virtax captures a Point: the machine's memory, CPU and disk at that instant, in a few milliseconds.",
  },
  {
    icon: RiGitBranchLine,
    title: "2 · Fork any step",
    text: "Fork a step and a new machine starts from its Point in about 0.2 s. The agent wakes up still waiting for that call, with its files and memory exactly as they were. You choose the answer: the same one, a fresh live one, or your own edit.",
  },
  {
    icon: RiArrowLeftRightLine,
    title: "3 · Compare and check",
    text: "Diff lines two branches up step by step and shows where they part. Clone safety shows what each fork did when it woke up, so its random numbers, ids and keys never repeat its siblings'.",
  },
];

export function Guide({ onClose }: { onClose: () => void }) {
  return (
    <section aria-labelledby="guide-title" className="mx-6 mb-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 id="guide-title" className="text-headline-semibold text-text-primary">
            How to read this page
          </h2>
          <p className="mt-1 max-w-3xl text-body-2-regular text-text-secondary">
            Snapreacher records an agent's run as a list of steps you can go back to. Pick a run at the top, a branch on the left, then a step in the timeline.
          </p>
        </div>
        <CloseButton size="sm" aria-label="Hide this guide" onClick={onClose} />
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        {IDEAS.map(({ icon: Icon, title, text }) => (
          <div key={title} className="flex gap-3 rounded-2xl bg-background-secondary-default p-4">
            <Icon className="mt-0.5 size-5 shrink-0 text-foreground-icon-secondary" aria-hidden />
            <div>
              <h3 className="text-body-semibold text-text-primary">{title}</h3>
              <p className="mt-1 text-body-2-regular text-text-secondary">{text}</p>
            </div>
          </div>
        ))}
      </div>
      <dl className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-body-2-regular text-text-secondary">
        <dt className="text-body-2-semibold text-text-primary">Who answered a call:</dt>
        <dd className="flex items-center gap-1.5">
          <SourceChip source="live" /> the real upstream
        </dd>
        <dd className="flex items-center gap-1.5">
          <SourceChip source="recorded" /> played back from an earlier branch
        </dd>
        <dd className="flex items-center gap-1.5">
          <SourceChip source="edited" /> your edit, from the fork dialog
        </dd>
        <dd className="flex items-center gap-1.5">
          <span className="text-caption-1-semibold text-status-orange-text">diverged</span> the agent asked something new, so it went live
        </dd>
        <dd className="flex items-center gap-1.5">
          <RiCornerDownRightLine className="size-3.5 text-foreground-icon-tertiary" aria-hidden />
          <Chip variant="caption" color="soft">
            grey row
          </Chip>
          made by the parent branch, before the fork
        </dd>
      </dl>
    </section>
  );
}
