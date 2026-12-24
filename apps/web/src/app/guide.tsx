// "How to read this page": the three ideas behind the UI, and what each chip means.
import { RiArrowLeftRightLine, RiCameraLensLine, RiCornerDownRightLine, RiGitBranchLine } from "@remixicon/react";
import { CloseButton } from "@/components/base/buttons/close-button";
import { SourceChip } from "./bits";

const IDEAS = [
  { icon: RiCameraLensLine, title: "Every call is a step", text: "with a snapshot of the whole machine" },
  { icon: RiGitBranchLine, title: "Fork any step", text: "to rerun the agent from that moment" },
  { icon: RiArrowLeftRightLine, title: "Compare", text: "to see where two runs went different ways" },
];

export function Guide({ onClose }: { onClose: () => void }) {
  return (
    <section aria-label="How it works" className="mx-6 mb-4 rounded-3xl border border-border-button-default bg-background-primary-default px-5 py-4">
      <div className="flex items-center gap-4">
        <ol className="grid flex-1 gap-3 md:grid-cols-3">
          {IDEAS.map(({ icon: Icon, title, text }) => (
            <li key={title} className="flex items-center gap-3">
              <Icon className="size-5 shrink-0 text-foreground-icon-secondary" aria-hidden />
              <span className="text-body-2-regular text-text-secondary">
                <span className="text-body-2-semibold text-text-primary">{title}</span> {text}
              </span>
            </li>
          ))}
        </ol>
        <CloseButton size="sm" aria-label="Hide this guide" onClick={onClose} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-separator-border pt-3 text-caption-1-regular text-text-tertiary">
        <span className="flex items-center gap-1.5">
          <SourceChip source="live" /> real API
        </span>
        <span className="flex items-center gap-1.5">
          <SourceChip source="recorded" /> played back
        </span>
        <span className="flex items-center gap-1.5">
          <SourceChip source="edited" /> your edit
        </span>
        <span className="flex items-center gap-1.5">
          <RiCornerDownRightLine className="size-3.5 text-foreground-icon-tertiary" aria-hidden /> from before the fork
        </span>
      </div>
    </section>
  );
}
