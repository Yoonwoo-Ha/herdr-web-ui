import type { ReactNode } from "react";
import { ChevronLeft } from "lucide-react";

import { useT } from "../lib/i18n.ts";

export interface RelayStepBack { readonly label: string; readonly onClick: () => void }

/**
 * One step of a pairing on a plain page: Back at the top left, a thin bar for how far the pairing is,
 * an optional note of what it waits for, then the step's own content, whose actions sit at the foot.
 */
export function RelayStepFrame({ step, back, note, children }: {
  readonly step: 1 | 2 | 3 | null; readonly back: RelayStepBack | null; readonly note: string | null; readonly children: ReactNode;
}) {
  const t = useT();
  return (
    <div className="relay-step flex w-[min(100%,var(--relay-step-w))] min-w-0 flex-col self-stretch text-text min-[600px]:min-h-[min(100%,var(--relay-step-h))] min-[600px]:self-center [&_.relay-shell-actions]:mt-auto [&_.relay-shell-actions]:pt-6 [&_.relay-shell-actions_.btn-primary]:min-h-[calc(var(--touch-target)+var(--space-1))] [&_.relay-shell-actions_.btn-primary]:rounded-lg [&_.relay-shell-actions_.btn-primary]:font-semibold [&_.relay-shell-copy]:mt-2 [&_.relay-shell-copy]:wrap-anywhere [&_.relay-shell-title]:m-0 [&_.relay-shell-title]:text-display [&_.relay-shell-title]:font-bold [&_.sheep-badge]:mb-4">
      {note !== null && <div className="relay-step-note mb-4 flex min-w-[60%] items-center justify-between gap-3 self-center rounded-lg border border-border bg-panel px-4 py-3 text-sm text-text shadow-card [&>.boot-spinner]:size-4 [&>.boot-spinner]:flex-none" aria-hidden="true"><span>{note}</span><span className="boot-spinner" /></div>}
      <div className="relay-step-top flex min-h-8">
        {back && <button type="button" className="relay-step-back relative grid size-8 cursor-pointer place-items-center rounded-pill border border-border bg-elevated p-0 text-text-dim before:absolute before:top-1/2 before:left-1/2 before:h-[var(--touch-target)] before:w-[var(--touch-target)] before:-translate-x-1/2 before:-translate-y-1/2 before:content-[''] hover:border-border-strong hover:text-text-strong focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] [&>svg]:size-[var(--icon-size)]" aria-label={back.label} onClick={back.onClick}><ChevronLeft aria-hidden="true" /></button>}
      </div>
      {step !== null && <div className="relay-step-progress mt-4 mb-6 h-[var(--relay-step-bar)] overflow-hidden rounded-pill bg-switch-track shadow-inset" role="progressbar" aria-label={t("Pair")} aria-valuemin={1} aria-valuemax={3} aria-valuenow={step} aria-valuetext={t("Step {n} of {total}", { n: String(step), total: "3" })} data-step={step}><span className={`block h-full rounded-[inherit] bg-primary ${step === 3 ? "w-full" : step === 2 ? "w-2/3" : "w-1/3"}`} /></div>}
      {children}
    </div>
  );
}
