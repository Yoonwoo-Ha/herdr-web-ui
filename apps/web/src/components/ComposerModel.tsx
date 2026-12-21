import { useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, LoaderCircle, RotateCw, Terminal, TriangleAlert } from "lucide-react";
import { listedModels, offersPart, type ModelPart } from "../lib/paneModel.ts";
import type { usePaneModel } from "../lib/usePaneModel.ts";
import { ModelPicker } from "./ModelPicker.tsx";
import { cn } from "./ui/cn.ts";
import { menuItemClasses } from "./ui/menuClasses.ts";
import { useT } from "../lib/i18n.ts";
import { PaneShownContext, PaneTerminalContext } from "../lib/paneSubmitContext.ts";

interface ModelSwitchProps {
  control: ReturnType<typeof usePaneModel>;
  children: ReactNode;
}

/** Read-only panes show the same label without an interactive button. */
export function ModelSwitch({ control, children }: ModelSwitchProps) {
  const t = useT();
  const { state, trouble } = control;
  const choosable = offersPart(state, "model") || offersPart(state, "effort");
  return choosable || trouble !== null || control.phase.kind !== "idle"
    ? <ModelButton key={state?.binding} control={control}>{children}</ModelButton>
    : <span className="composer-model-info" aria-label={t("Model and reasoning")}>{children}</span>;
}

/** Announce immediately, delaying the spinner to avoid flicker for quick changes. */
const SPINNER_AFTER_MS = 1_000;

function ModelButton({ control, children }: ModelSwitchProps) {
  const t = useT();
  const paneShown = useContext(PaneShownContext);
  const openTerminal = useContext(PaneTerminalContext);
  const anchor = useRef<HTMLButtonElement>(null);
  const [start, setStart] = useState<ModelPart | "search" | null>(null);
  const id = useId();
  const { state } = control;
  const { phase, change, settle, trouble, opener } = control;
  const close = useCallback(() => { setStart(null); settle(); }, [settle]);
  useEffect(() => { if (!paneShown) setStart(null); }, [paneShown]);

  const changing = phase.kind === "changing";
  useEffect(() => {
    opener.current = (part) => {
      if (changing || !paneShown) return false;
      setStart(part);
      return true;
    };
    return () => { opener.current = null; };
  }, [opener, changing, paneShown]);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!changing) { setSlow(false); return; }
    const timer = window.setTimeout(() => setSlow(true), SPINNER_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [changing]);
  const refused = phase.kind === "failed" ? phase.reason || t("The agent did not take that choice") : null;
  const alert = refused !== null || trouble?.kind === "unread";
  const says = phase.kind === "changing" ? phase.of === "model" ? t("Changing the model…") : t("Changing the reasoning level…") : refused;
  const visible = start !== null && paneShown;
  const spinning = changing && slow;
  const foot = state?.via === "claude" ? t("Claude Code may also keep what you pick as its default for new sessions.")
    : state?.via === "agy" ? t("Antigravity also keeps what you pick as its default for new sessions.") : null;
  const toggle = () => {
    if (changing) { setSlow(true); return; }
    if (visible) { close(); return; }
    setStart("search");
    // An agent previously accessible only in Terminal may have a list by now.
    if (trouble?.kind === "terminal") control.readAgain();
  };
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={cn(
          "composer-model-info composer-model-switch inline-flex flex-[0_1_auto] items-center self-stretch min-w-0 p-0 border-0 rounded-pill bg-transparent text-inherit cursor-pointer aria-disabled:cursor-progress hover:[&_.composer-model]:text-text-strong hover:[&_.composer-model-switch-glyph]:text-text-strong [&:active:not([aria-disabled=true])_.composer-model]:text-text-strong [&:active:not([aria-disabled=true])_.composer-model-switch-glyph]:text-text-strong aria-expanded:[&_.composer-model-switch-glyph]:text-text-strong focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] [@media(pointer:coarse)]:relative [@media(pointer:coarse)]:before:content-[''] [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:top-1/2 [@media(pointer:coarse)]:before:right-0 [@media(pointer:coarse)]:before:left-0 [@media(pointer:coarse)]:before:h-[var(--touch-target)] [@media(pointer:coarse)]:before:-translate-y-1/2",
          alert && "is-failed",
        )}
        aria-haspopup="dialog"
        aria-expanded={visible}
        aria-busy={changing || undefined}
        aria-disabled={changing || undefined}
        title={says ?? trouble?.reason ?? t("Change the model")}
        onClick={toggle}
      >
        {children}
        <span
          className={cn(
            "composer-model-switch-glyph inline-flex flex-none w-[var(--icon-size-xs)] h-[var(--icon-size-xs)] [&_svg]:w-full [&_svg]:h-full",
            alert ? "text-status-blocked" : "text-text-dim",
            spinning && "composer-model-switch-spinner [animation:composer-model-spin_var(--dur-spin)_steps(8)_infinite] motion-reduce:animate-none",
          )}
          aria-hidden="true"
        >
          {spinning ? <LoaderCircle /> : alert ? <TriangleAlert /> : <ChevronDown />}
        </span>
        {says !== null && <span className="visually-hidden">{says}</span>}
      </button>

      {visible && anchor.current && (
        <ModelPicker anchor={anchor.current} agent={control.agent} start={start} onClose={close}
          models={state ? listedModels(state) : []} efforts={state?.efforts ?? []}
          current={state?.current ?? { model: null, effort: null }} onPick={(pick) => void change(pick)}
          describedBy={refused || trouble ? id : undefined} footer={foot}>
          {refused && <p id={id} className="composer-model-refused" tabIndex={-1}>
            <TriangleAlert aria-hidden="true" />{refused}
          </p>}
          {trouble && <div className="composer-model-trouble">
            <p id={id} className={cn("composer-model-note", trouble.kind === "unread" && "is-failed")} tabIndex={-1}>
              {trouble.kind === "unread" && <TriangleAlert aria-hidden="true" />}
              {trouble.kind === "unread" ? t("Could not read the agent's models: {reason}", { reason: trouble.reason }) : trouble.reason}
            </p>
            {trouble.kind === "terminal" && openTerminal && <>
              {trouble.reason.includes("/model") && <p className="composer-model-note">
                {t("Enter /model at the agent’s prompt. Opening Terminal won’t type anything.")}
              </p>}
              <button type="button" className={menuItemClasses("composer-model-terminal mx-2 mb-2")}
                onClick={() => { close(); openTerminal(); }}>
                <Terminal aria-hidden="true" />{t("Open Terminal")}
              </button>
            </>}
            {trouble.kind === "unread" && <button type="button" className={menuItemClasses("composer-model-retry mx-2 mb-2")}
              onClick={() => { close(); control.readAgain(); }}>
              <RotateCw aria-hidden="true" />{t("Try again")}
            </button>}
          </div>}
        </ModelPicker>
      )}
    </>
  );
}
