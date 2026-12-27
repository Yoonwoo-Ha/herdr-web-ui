import { Popover } from "@base-ui/react/popover";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { browserStorage as storage, finishHints, FIRST_HINTS_KEY, hintsPending } from "../../../../next/bridge/lib/firstHints.ts";
import { useT } from "../lib/i18n.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { UiPopover, UiPopoverContent } from "./ui/Popover.tsx";

const WATCH_AT_FIRST = 600;
const WATCH_AFTER_INPUT = 60;

const ANCHORS = [".view-switch", ".agents-sidebar > .agent-section-toggle", ".machine-new-row"] as const;

const visible = (selector: string): HTMLElement | null => {
  const node = document.querySelector<HTMLElement>(selector);
  const box = node?.getBoundingClientRect();
  return node && box && box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < window.innerWidth && box.top < window.innerHeight ? node : null;
};

export function FirstStartHints({ active }: { active: boolean }) {
  const t = useT();
  const [pending, setPending] = useState(() => { const store = storage(); return store !== null && hintsPending(store); });
  const [step, setStep] = useState(0);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  const refocus = useRef(false);
  const hints = [
    { title: t("Chat or Terminal"), text: t("Same agent, two views.") },
    { title: t("Waiting agents first"), text: t("From every workspace.") },
    { title: t("Start another agent"), text: t("Pick a folder to start in.") },
  ];
  // where the sidebar is drawn beside the pane: up to 768px it is a closed drawer (MachineSidebar.tsx DRAWER_QUERY)
  const wide = useMediaQuery("(min-width: 769px)");
  const shown = active && pending && wide;
  const finish = (): void => {
    const store = storage();
    if (store !== null) finishHints(store);
    setPending(false);
  };
  usePhoneSheetBack(finish, shown && anchor !== null);
  useEffect(() => {
    const onStorage = (event: StorageEvent): void => { if (event.key === FIRST_HINTS_KEY || event.key === null) { const store = storage(); setPending(store !== null && hintsPending(store)); } };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (!shown || anchor !== null) return;
    const locate = (): boolean => {
      if (step === 0 && visible(ANCHORS[0]) === null) return false;
      for (let index = step; index < ANCHORS.length; index++) {
        const node = visible(ANCHORS[index]!);
        if (node !== null) { if (index !== step) setStep(index); setAnchor(node); return true; }
      }
      finish();
      return true;
    };
    if (locate()) return;
    let frame = 0;
    let looks = 0;
    const observer = new MutationObserver(() => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (locate()) stop();
        else if (--looks === 0) observer.disconnect();
      });
    });
    const watch = (budget: number): void => {
      if (looks === 0) observer.observe(document.body, { childList: true, subtree: true });
      looks = Math.max(looks, budget);
    };
    const rewatch = (): void => watch(WATCH_AFTER_INPUT);
    const stop = (): void => {
      observer.disconnect();
      document.removeEventListener("pointerup", rewatch, true);
      document.removeEventListener("keyup", rewatch, true);
    };
    watch(WATCH_AT_FIRST);
    document.addEventListener("pointerup", rewatch, true);
    document.addEventListener("keyup", rewatch, true);
    return () => { stop(); cancelAnimationFrame(frame); };
  }, [shown, step, anchor]); // eslint-disable-line react-hooks/exhaustive-deps

  // a replaced or hidden anchor clears itself so the hint re-locates rather than floating in a corner
  useEffect(() => {
    if (!shown || anchor === null) return;
    const check = (): void => {
      const box = anchor.getBoundingClientRect();
      if (!anchor.isConnected || box.width === 0 || box.height === 0) setAnchor(null);
    };
    const observer = new ResizeObserver(check);
    observer.observe(anchor);
    window.addEventListener("resize", check);
    return () => { observer.disconnect(); window.removeEventListener("resize", check); };
  }, [shown, anchor]);

  useLayoutEffect(() => {
    if (!shown || anchor === null || card === null || !refocus.current) return;
    refocus.current = false;
    card.querySelector<HTMLButtonElement>(".btn-primary")?.focus();
  }, [shown, anchor, card, step]);

  if (!shown || anchor === null) return null;
  const hint = hints[step]!;
  const last = step === hints.length - 1;
  const side = anchor.getBoundingClientRect().left < window.innerWidth / 3 ? "right" : "bottom";
  const next = (): void => {
    if (last) { finish(); return; }
    refocus.current = card?.contains(document.activeElement) === true;
    setAnchor(null);
    setStep(step + 1);
  };
  return (
    <UiPopover
      open
      manageBack={false}
      onOpenChange={(nextOpen, details) => {
        if (nextOpen) return;
        if (details.reason === "outside-press" || details.reason === "focus-out") { details.cancel(); return; }
        if (details.reason === "escape-key") details.event.stopPropagation();
        finish();
      }}
    >
      <UiPopoverContent
        ref={setCard}
        anchor={anchor}
        side={side}
        sideOffset={12}
        role="dialog"
        aria-modal="false"
        aria-labelledby="first-hint-title"
        initialFocus={false}
        finalFocus={false}
        positionerClassName="z-[var(--z-popover)]"
        className="first-hint relative flex flex-col gap-[var(--space-2)] w-[min(320px,calc(100vw-var(--space-6)))] p-[var(--space-4)] border [border-width:var(--hairline)] border-border-hairline-active rounded-lg bg-surface-overlay shadow-menu text-text"
      >
        <Popover.Arrow className="w-[var(--space-2-5)] h-[var(--space-2-5)] rotate-45 border [border-width:var(--hairline)] border-border-hairline-active bg-surface-overlay data-[side=bottom]:-top-[var(--space-1-5)] data-[side=bottom]:border-r-0 data-[side=bottom]:border-b-0 data-[side=right]:-left-[var(--space-1-5)] data-[side=right]:border-t-0 data-[side=right]:border-r-0 data-[side=top]:-bottom-[var(--space-1-5)] data-[side=top]:border-t-0 data-[side=top]:border-l-0 data-[side=left]:-right-[var(--space-1-5)] data-[side=left]:border-b-0 data-[side=left]:border-l-0" />
        <h2 id="first-hint-title" className="first-hint-title m-0 pe-[var(--space-6)] text-text-strong text-md font-semibold leading-[var(--lh-tight)]">{hint.title}</h2>
        <p className="first-hint-text m-0 text-md leading-[var(--lh-base)] text-pretty">{hint.text}</p>
        <div className="first-hint-foot flex items-center justify-between mt-[var(--space-1)]">
          <span className="first-hint-count text-text-dim text-sm tabular-nums">{step + 1}/{hints.length}</span>
          <button type="button" className="btn btn-primary" onClick={next}>{last ? t("Done") : t("Next")}</button>
        </div>
        <button type="button" className="icon-button first-hint-close absolute top-[var(--space-2)] right-[var(--space-2)]" aria-label={t("Close")} title={t("Close")} onClick={finish}><X aria-hidden="true" /></button>
      </UiPopoverContent>
    </UiPopover>
  );
}
