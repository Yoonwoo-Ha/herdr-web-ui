import { useEffect, useMemo, useState, type RefObject } from "react";
import { ClipboardList, ClipboardCopy } from "lucide-react";

import type { AgentStatus, ConversationMetadata } from "../../../../packages/protocol/protocol.ts";
import { composerModelDraw, composerStatusWord } from "../lib/compose.ts";
import { useT } from "../lib/i18n.ts";
import type { Settings } from "../lib/settings-model.ts";
import { composerUsage, formatPercent, formatResetIn, HIGH_PERCENT, isCurrent, meterPercent, meterText, planForPane, recordedNote, resetSinceReadText, startedOver, statusWindows, usageName, useUsage, WARN_PERCENT, windowLabel } from "../lib/usage.ts";
import { AgentMark } from "./AgentMark.tsx";
import {
  COMPOSER_MODEL_ID_CLS,
  COMPOSER_MODEL_NAMED_CLS,
  COMPOSER_MODEL_NONE_CLS,
  COMPOSER_PILL_BARE_CLS,
  COMPOSER_PILL_CLS,
  COMPOSER_REASONING_CLS,
  COMPOSER_STATUS_CLS,
  COMPOSER_STATUS_META_CLS,
} from "./composerClasses.ts";
import { ContextRing } from "./ComposerContextRing.tsx";
import { EffortGlyph } from "./ModelPickerChoices.tsx";
import { ModelSwitch } from "./ComposerModel.tsx";
import { modelMakerMark, pillModel } from "../lib/modelName.ts";
import type { usePaneModel } from "../lib/usePaneModel.ts";
import { cn } from "./ui/cn.ts";

/** The plan meter of the pane's agent, read again when a window it shows resets. */
export function useComposerUsage(usageEnabled: boolean, kind: string | null, provider: string | undefined, settings: Settings, resolvedLanguage: string, remotePane = false) {
  const t = useT();
  const { report: usageReport, sourceStatus } = useUsage(usageEnabled, settings.usageSource);
  const remoteSource = sourceStatus?.kind === "remote";
  const suppressedLocalFallback = remotePane && (sourceStatus.kind === "fallback" || sourceStatus.kind === "local");
  const [usageNow, setUsageNow] = useState(() => Date.now());
  const usage = useMemo(
    () => usageEnabled && !suppressedLocalFallback && usageReport !== null ? composerUsage(usageReport.providers, kind, remoteSource ? [] : settings.usageOrder, remoteSource ? [] : settings.usageHidden, provider, settings.usageSort, settings.usageGlance, usageNow) : undefined,
    [usageEnabled, suppressedLocalFallback, usageReport, kind, remoteSource, settings.usageOrder, settings.usageHidden, provider, settings.usageSort, settings.usageGlance, usageNow],
  );
  const usageWindows = useMemo(() => (usage === undefined ? [] : statusWindows(usage)), [usage]);
  const resetSourceWindows = useMemo(() => {
    if (!usageEnabled || usageReport === null) return [];
    if (settings.usageSort === "manual") return usageWindows;
    const providerId = planForPane(kind, provider);
    if (providerId === null) return usageWindows;
    return usageReport.providers.filter((entry) => entry.id === providerId).flatMap((entry) => entry.windows);
  }, [usageEnabled, usageReport, settings.usageSort, usageWindows, kind, provider]);
  useEffect(() => {
    if (!usageEnabled || resetSourceWindows.length === 0) return;
    const now = Date.now();
    // Schedule a wake-up at the soonest upcoming reset deadline (plus a 30s fallback for relative reset countdowns)
    // so an unchanged report object still drops expired percentages and re-evaluates sort order once resets_at passes.
    const nextReset = resetSourceWindows
      .map((window) => window.resets_at === null ? NaN : Date.parse(window.resets_at))
      .filter((at) => Number.isFinite(at) && at > now)
      .reduce<number | null>((soonest, at) => soonest === null || at < soonest ? at : soonest, null);
    const delay = nextReset === null ? 30_000 : Math.min(30_000, Math.max(0, nextReset - now));
    const timer = setTimeout(() => setUsageNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [usageEnabled, resetSourceWindows, usageNow]);
  const meter = useMemo(() => {
    const now = usageNow;
    const activeLimit = usageWindows.find((window) => !startedOver(window, now));
    const detail = usageWindows.map((window) => {
      const reset = formatResetIn(window.resets_at, now);
      if (startedOver(window, now)) return `${windowLabel(window)} — · ${resetSinceReadText()}`;
      return `${windowLabel(window)} ${meterText(window, settings.usageCount)}${reset ? ` · ${t("Resets in {time}", { time: reset })}` : ""}`;
    }).join("\n");
    const caption = activeLimit === undefined ? "" : `${activeLimit.kind === "session" ? "5h" : windowLabel(activeLimit)} ${formatPercent(meterPercent(activeLimit, settings.usageCount))}`;
    const recorded = usage === undefined ? null : recordedNote(usage, now);
    const origin = usage?.originPc ?? (sourceStatus?.kind === "remote" ? sourceStatus.name : undefined);
    const titleHead = usage === undefined ? "" : origin ? `${usageName(usage)} (${origin})` : usageName(usage);
    const accessible = usage === undefined ? "" : `${t("Subscription usage")}: ${titleHead}, ${recorded ? `${recorded.join(", ")}, ` : ""}${detail.replaceAll("\n", ", ")}`;
    return { usageActiveLimit: activeLimit, usageDetail: detail, usageCaption: caption, usageRecorded: recorded, usageAccessible: accessible, usageTitleHead: titleHead };
  }, [usageWindows, usage, usageNow, settings.usageCount, sourceStatus, resolvedLanguage, t]);
  return { usage, ...meter };
}

/** Fits the status row to its card: marks data-model, data-step-out, data-hint-alone and data-meta-empty. */
export function fitComposerStatus(status: HTMLElement, surface: HTMLElement | null, hint: HTMLElement | null): void {
  // Fitting temporarily exposes hidden labels and unwraps hints. Keep those measurement
  // layouts from moving the focused textarea before the final attributes are restored.
  const rows = surface?.style.gridTemplateRows ?? "";
  if (surface) surface.style.gridTemplateRows = getComputedStyle(surface).gridTemplateRows;
  try {
    status.removeAttribute("data-model");
    status.removeAttribute("data-hint-alone");
    status.removeAttribute("data-meta-empty");
    surface?.removeAttribute("data-step-out");
    const clipped = (selector: string): boolean => {
      const item = status.querySelector<HTMLElement>(selector);
      return item !== null && item.scrollWidth > item.clientWidth;
    };
    // the model's name and the plan mode icon stand whole: while the row cuts the name or pushes the icon out, the rest
    // gives way one step at a time. The level first, then the plan chip's step, its background part and its counts,
    // then the pill's own room (the agent's mark, the gaps); only a name too long for the row alone wraps
    const mode = status.querySelector<HTMLElement>(".composer-mode");
    const short = (): boolean => clipped(".composer-model")
      || (mode !== null && mode.getBoundingClientRect().left < status.getBoundingClientRect().left - 0.5);
    if (composerModelDraw({ modelClipped: clipped(".composer-model"), effortClipped: clipped(".composer-reasoning") }) === "no-effort") {
      status.setAttribute("data-model", "no-effort");
    }
    // the chip gives way only where it shares the row: beside a sentence on a line of its own it takes no room from the name
    const toggle = surface?.querySelector<HTMLElement>(".bg-tasks-toggle")?.getBoundingClientRect();
    const row = status.getBoundingClientRect();
    const chipBeside = toggle !== undefined && toggle.width > 0 && toggle.top < row.bottom && toggle.bottom > row.top;
    const chip: string[] = [];
    for (const part of ["step", "tasks", "counts"] as const) {
      if (!surface || !chipBeside || !short()) break;
      chip.push(part);
      surface.setAttribute("data-step-out", chip.join(" "));
    }
    for (const draw of ["tight", "wrap"] as const) {
      if (!short()) break;
      status.setAttribute("data-model", draw);
    }
    if (!hint) return;
    const meta = status.querySelector<HTMLElement>(".composer-status-meta")?.getBoundingClientRect();
    if (!meta || meta.width <= 1) status.setAttribute("data-meta-empty", "");
    const line = hint.getBoundingClientRect();
    const beside = meta !== undefined && meta.width > 1 && meta.bottom > line.top && meta.top < line.top + line.height / 2 && meta.right <= line.left + 1;
    if (!beside) status.setAttribute("data-hint-alone", "");
  } finally {
    if (surface) surface.style.gridTemplateRows = rows;
  }
}

export interface ComposerStatusRowProps {
  statusRef: RefObject<HTMLDivElement | null>;
  hintRef: RefObject<HTMLSpanElement | null>;
  active: boolean;
  connected: boolean;
  shownStatus: AgentStatus;
  hint: string | null;
  hintText: string | null;
  agent: string | null;
  agentLabel: string;
  paneModel: ReturnType<typeof usePaneModel>;
  metadata: ConversationMetadata | null | undefined;
  mobile: boolean;
  usage: ReturnType<typeof useComposerUsage>;
  backgroundTasks: number;
  /** local: Settings → Chat's "Copy selection as shown", switched here, just left of the model */
  copyAsShown: boolean;
  onCopyAsShown: (on: boolean) => void;
}

/**
 * Between the two control groups of the card's last row. The agent's name, its separator and the
 * state word are read, not drawn: the header names the agent, and Stop, the live row and
 * the prompt card say the state. All state words stay available to assistive tech only.
 * The model's name is never cut: where the row is short, the rest gives way to it (fitComposerStatus marks data-model)
 */
export function ComposerStatusRow({
  statusRef, hintRef, active, connected, shownStatus, hint, hintText, agent, agentLabel, paneModel,
  metadata, mobile, usage: { usage, usageActiveLimit, usageDetail, usageCaption, usageRecorded, usageAccessible, usageTitleHead }, backgroundTasks,
  copyAsShown, onCopyAsShown,
}: ComposerStatusRowProps) {
  const t = useT();
  const { model: shownModel, effort: shownEffort } = paneModel.shown;
  const model = useMemo(() => shownModel ? pillModel(shownModel, paneModel.state) : null, [shownModel, paneModel.state]);
  const mark = model && modelMakerMark(model.id) === "agy" ? "agy" : agent;
  const effortLabel = paneModel.state?.efforts.find(({ id }) => id === shownEffort)?.label || shownEffort;
  const emptyLabel = paneModel.state && paneModel.state.models.length > 1 ? t("Select model") : t("Model —");
  const modelShown = Boolean(model || shownEffort || paneModel.trouble || paneModel.state);
  const modelCls = !model ? COMPOSER_MODEL_NONE_CLS : model.named ? COMPOSER_MODEL_NAMED_CLS : COMPOSER_MODEL_ID_CLS;
  const modelInner = (
    <>
      <span className={modelCls} title={model?.id ?? t("Model not available")}>{model?.text ?? emptyLabel}</span>
      {/* behind a name the id as received is still read; a touch cannot reach the title */}
      {model?.named && <span className="composer-model-id visually-hidden">{model.id}</span>}
      {/* no level recorded: nothing is drawn for it, no dot and no dash; the sentence is still read */}
      <span className={shownEffort ? COMPOSER_REASONING_CLS : "composer-reasoning visually-hidden"} title={shownEffort ? t("Reasoning effort: {effort}", { effort: shownEffort }) : t("Reasoning effort not available")}>
        <span className="composer-reasoning-full visually-hidden">{t("Reasoning {effort}", { effort: effortLabel ?? "—" })}</span>
        {shownEffort && <>
          {paneModel.state?.efforts.length
            ? <EffortGlyph level={shownEffort} />
            : <span className="composer-reasoning-dot mr-[var(--space-2)]" aria-hidden="true">·</span>}
          <span className="composer-reasoning-short inline-block align-bottom" translate="no" aria-hidden="true">{effortLabel}</span>
        </>}
      </span>
    </>
  );
  return (
    <div ref={statusRef} className={COMPOSER_STATUS_CLS} role="status" aria-live={active ? undefined : "off"} data-status={shownStatus}
      data-offline={connected ? undefined : ""} data-hint={hint ?? undefined}>
      {/* everything but the sentence: one row that never wraps, also where the sentence takes a line of its own */}
      <span className={COMPOSER_STATUS_META_CLS}>
        <span className="composer-agent-label visually-hidden">{agentLabel}</span>
        <span className="composer-status-separator visually-hidden" aria-hidden="true">·</span>
        <strong className="visually-hidden">{t(composerStatusWord(shownStatus))}</strong>
        {/* the mark, the model, the level and the context ring as one quiet pill. Nothing to press but the model where
            its agent takes a change from here (ComposerModel.tsx), and on a touch screen the ring, which shows its
            number (ComposerContextRing.tsx). A pane that names no model draws no pill
            (.is-bare): the mark, a level if it has one, and the ring stand in the row as they are */}
        {/* local: the same setting as Settings → Chat, small, just left of the model */}
        <button
          type="button"
          className="composer-copy-shown"
          aria-label={t("Copy selection as shown")}
          title={t("Copy selection as shown")}
          aria-pressed={copyAsShown}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onCopyAsShown(!copyAsShown)}
        >
          <ClipboardCopy aria-hidden="true" />
        </button>
        <span className={shownModel ? COMPOSER_PILL_CLS : COMPOSER_PILL_BARE_CLS}>
          {mark && <span className="contents" aria-hidden="true"><AgentMark agent={mark} size={14} /></span>}
          {modelShown && <ModelSwitch control={paneModel}>{modelInner}</ModelSwitch>}
          {/* plan mode (Claude Code's, or a Codex Ovis started) is the one mode the pill marks: in words on a desktop, as an
              icon on a phone, where the row has no room for them; every other mode draws nothing */}
          {metadata?.permission_mode === "plan" && (mobile
            ? <span className="composer-mode inline-flex flex-none [&_svg]:w-[var(--icon-size-xs)] [&_svg]:h-[var(--icon-size-xs)]" role="img" aria-label={t("Plan mode")} title={t("Plan mode")}>
              <ClipboardList aria-hidden="true" />
            </span>
            : <span className="composer-mode is-text inline-flex flex-none items-baseline whitespace-nowrap">
              <span className="composer-reasoning-dot mr-[var(--space-2)]" aria-hidden="true">·</span>{t("Plan mode")}
            </span>)}
          {metadata?.context && <ContextRing context={metadata.context} pressable={mobile} />}
          {usage !== undefined && isCurrent(usage) && usageActiveLimit !== undefined && <span
            className={cn(
              "composer-usage flex-none text-xs tabular-nums",
              usageActiveLimit.used_percent >= HIGH_PERCENT
                ? "is-high text-status-blocked"
                : usageActiveLimit.used_percent >= WARN_PERCENT
                  ? "is-warn text-notice"
                  : "text-text-dim",
              usage.recorded && "is-recorded underline decoration-dotted underline-offset-[3px]",
            )}
            title={`${usageTitleHead}${usageRecorded ? `\n${usageRecorded.join("\n")}` : ""}\n${usageDetail}`}
          >
            <span aria-hidden="true">{usageCaption}</span>
            <span className="visually-hidden">{usageAccessible}</span>
          </span>}
        </span>
        {/* the chip is a button in the left controls; its count is still said here, where a change is announced */}
        {backgroundTasks > 0 && <span className="composer-task-count visually-hidden">{t(backgroundTasks === 1 ? "{n} background task" : "{n} background tasks", { n: backgroundTasks })}</span>}
      </span>
      {hintText !== null && (
        <span
          ref={hintRef}
          className={cn(
            "composer-status-hint flex-[0_1_auto] max-w-full leading-[var(--lh-base)] whitespace-normal group-data-[hint-alone]/status:basis-full",
            hint === "no-room" && "is-over text-notice",
          )}
          title={hintText}
        >
          <span className="composer-status-hint-dot group-data-[hint-alone]/status:hidden" aria-hidden="true">· </span>{hintText}
        </span>
      )}
    </div>
  );
}
