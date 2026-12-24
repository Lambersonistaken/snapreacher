// "How it works": the three ideas behind the UI, as three small cards.
import { RiArrowGoBackLine, RiArrowLeftRightLine, RiCameraLensLine } from "@remixicon/react";
import { CloseButton } from "@/components/base/buttons/close-button";

const IDEAS = [
  { icon: RiCameraLensLine, title: "Every model call is a step", text: "The agent's computer is saved before each one" },
  { icon: RiArrowGoBackLine, title: "Restart from any step", text: "Pick an answer and the agent carries on from there" },
  { icon: RiArrowLeftRightLine, title: "Compare runs", text: "See the step where two runs split" },
];

export function Guide({ onClose }: { onClose: () => void }) {
  return (
    <section aria-label="How it works" className="relative mx-6 mb-4 grid gap-3 md:grid-cols-3">
      {IDEAS.map(({ icon: Icon, title, text }, i) => (
        <div key={title} className="flex items-start gap-3 rounded-2xl border border-border-button-default bg-background-primary-default p-4 pe-10">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-background-secondary-default">
            <Icon className="size-4 text-foreground-icon-secondary" aria-hidden />
          </span>
          <span className="flex flex-col gap-0.5">
            <span className="text-body-2-semibold text-text-primary">
              <span className="me-1.5 font-mono text-text-tertiary">{i + 1}</span>
              {title}
            </span>
            <span className="text-body-2-regular text-text-secondary">{text}</span>
          </span>
        </div>
      ))}
      <CloseButton size="sm" aria-label="Hide this guide" onClick={onClose} className="absolute end-2 top-2" />
    </section>
  );
}
