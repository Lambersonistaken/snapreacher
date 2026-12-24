// "How to read this page": the three ideas behind the UI, and what each chip means.
import { RiArrowGoBackLine, RiArrowLeftRightLine, RiCameraLensLine, RiCornerDownRightLine } from "@remixicon/react";
import { CloseButton } from "@/components/base/buttons/close-button";
import { SourceChip } from "./bits";

const IDEAS = [
  { icon: RiCameraLensLine, title: "Every model call is a step.", text: "The agent's whole computer is saved just before it." },
  { icon: RiArrowGoBackLine, title: "Restart from any step.", text: "The agent picks up from that exact moment, with any answer you choose." },
  { icon: RiArrowLeftRightLine, title: "Compare runs", text: "to see where they went different ways." },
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
          <SourceChip source="live" /> the real model answered
        </span>
        <span className="flex items-center gap-1.5">
          <SourceChip source="recorded" /> played back from an earlier run
        </span>
        <span className="flex items-center gap-1.5">
          <SourceChip source="edited" /> an answer you wrote
        </span>
        <span className="flex items-center gap-1.5">
          <RiCornerDownRightLine className="size-3.5 text-foreground-icon-tertiary" aria-hidden /> happened before the restart
        </span>
      </div>
    </section>
  );
}
