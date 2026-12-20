/**
 * Shared model picker, adapted from T3 Code's ProviderModelPicker (MIT, Copyright (c) 2026 T3 Tools Inc.).
 * See THIRD_PARTY_NOTICES.md. The caller owns its choices and the only path that can apply them.
 */
import { Dialog } from "@base-ui/react/dialog";
import { Box, ChevronDown } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { agentDisplayName } from "../../../../packages/protocol/agent-names.ts";
import type { ModelChange, PaneModelChoice, PaneModelEffort, PaneModelSelection } from "../../../../packages/protocol/pane-model.ts";
import { useT } from "../lib/i18n.ts";
import { isImeComposingKey } from "../lib/ime.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { modelMakerMark, reportedModelName } from "../lib/modelName.ts";
import { favoriteKey } from "../lib/modelPicker.ts";
import type { ModelPart } from "../lib/paneModel.ts";
import { safeAreaInsets } from "../lib/safeArea.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { SHEET_QUERY, useSheetSwipe } from "../lib/sheets.ts";
import { typeAheadFocused } from "../lib/typeAhead.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { AgentMark } from "./AgentMark.tsx";
import { useCloseWhenAnchorHidden } from "./anchorHidden.ts";
import { EffortChoices, EffortGlyph, ModelChoices } from "./ModelPickerChoices.tsx";
import { UiPopover, UiPopoverContent } from "./ui/Popover.tsx";
import { cn } from "./ui/cn.ts";
import "./ComposerModel.css";

export interface ModelPickerData {
  agent: string | null;
  models: readonly PaneModelChoice[];
  efforts: readonly PaneModelEffort[];
  current: PaneModelSelection;
  onPick: (change: ModelChange) => void;
  /** A launch may omit either flag. Live controls accept only listed IDs. */
  launch?: boolean;
  onCustom?: (() => void) | undefined;
}

interface FieldProps {
  picker: ModelPickerData;
  part: ModelPart;
  label: string;
  text: string;
  id?: string;
  describedBy?: string | undefined;
  disabled?: boolean;
  busy?: boolean;
}

/** Both launch fields open the same panel, starting at the field that was pressed. */
export function ModelFieldButton({ picker, part, label, text, id, describedBy, disabled, busy }: FieldProps) {
  const [open, setOpen] = useState(false);
  const valueId = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => { if (disabled) close(); }, [disabled, close]);
  const value = picker.current[part];
  const mark = part === "model" && value ? modelMakerMark(value) ?? picker.agent : null;
  return (
    <>
      <button ref={anchor} type="button" id={id} className="model-field-button" value={value ?? ""}
        aria-label={label} aria-describedby={describedBy ? `${valueId} ${describedBy}` : valueId} aria-haspopup="dialog" aria-expanded={open}
        aria-busy={busy || undefined} disabled={disabled} title={value || text} onClick={() => setOpen(!open)}>
        {part === "effort" ? <EffortGlyph level={value} />
          : mark ? <span aria-hidden="true"><AgentMark agent={mark} size={16} /></span> : <Box aria-hidden="true" />}
        <span className="model-field-name" id={valueId} translate={value ? "no" : undefined}>{text}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      {open && !disabled && anchor.current && <ModelPicker {...picker} anchor={anchor.current}
        align={part === "model" ? "start" : "end"} onClose={close} start={part === "model" ? "search" : part} />}
    </>
  );
}

interface PickerProps extends ModelPickerData {
  anchor: HTMLElement;
  align?: "start" | "end";
  start: ModelPart | "search";
  onClose: () => void;
  describedBy?: string | undefined;
  children?: ReactNode;
  footer?: string | null;
}

const POPOVER_GAP = 4;
const POPOVER_EDGE = 8;
const ACTIVE_EFFORT = '.composer-model-efforts [role="radio"][tabindex="0"]';
const ACTIVE_MODEL = '.composer-model-models [role="radio"][tabindex="0"]';
const ACTIVE_SOURCE = '.picker-sources [aria-pressed="true"]';
const GROUPS = ".composer-model-models, .composer-model-efforts, .picker-sources";

/** Arrows move focus only. Enter or Space is the user's explicit change. */
function moveFocus(event: ReactKeyboardEvent<HTMLDivElement>, sheet: boolean) {
  if (isImeComposingKey(event) || event.altKey || event.ctrlKey || event.metaKey) return;
  const panel = event.currentTarget;
  const from = event.target as HTMLElement;
  const group = from.closest<HTMLElement>(GROUPS);
  const field = panel.querySelector<HTMLInputElement>('input[type="search"]');
  const source = panel.querySelector<HTMLElement>(ACTIVE_SOURCE);
  const effort = panel.querySelector<HTMLElement>(ACTIVE_EFFORT);
  const model = panel.querySelector<HTMLElement>(ACTIVE_MODEL);
  const focus = (next: HTMLElement | null | undefined) => {
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    next.focus();
  };

  if (event.key === "Tab") {
    const custom = panel.querySelector<HTMLElement>(".picker-custom");
    const retry = panel.querySelector<HTMLElement>(".composer-model-retry");
    const steps = [retry, source, field, model, custom, effort].filter((node): node is HTMLElement => !!node);
    const start = steps.includes(from) ? from : group?.querySelector<HTMLElement>('[tabindex="0"]');
    const index = steps.findIndex((node) => node === start);
    const next = steps[index + (event.shiftKey ? -1 : 1)] ?? (sheet ? steps.at(event.shiftKey ? -1 : 0) : null);
    if (next) focus(next);
    else if (sheet) event.preventDefault();
    return;
  }
  if (!group || event.shiftKey || from.matches(".picker-custom, .picker-clear")) return;
  const key = event.key;
  const rail = group.classList.contains("picker-sources");
  const levels = group.classList.contains("composer-model-efforts");
  if (key === "ArrowRight" && rail) return focus(field ?? model);
  if (key === "ArrowLeft" && levels && !sheet) return focus(field ?? model);
  if (key === "ArrowRight" && !rail && !levels && (from !== field || !field?.value)) return focus(effort);
  if (key === "ArrowLeft" && !rail && !levels && (from !== field || !field?.value)) return focus(source);
  const next = key === "ArrowDown" || (sheet && levels && key === "ArrowRight");
  const previous = key === "ArrowUp" || (sheet && levels && key === "ArrowLeft");
  if (from === field ? !next : !next && !previous && key !== "Home" && key !== "End") return;
  const rows = [...group.querySelectorAll<HTMLElement>(rail ? "button" : '[role="radio"], .composer-model-more')];
  const index = rows.indexOf(from);
  if (key === "Home" || from === field) return focus(rows[0]);
  if (key === "End") return focus(rows.at(-1));
  if (previous && index === 0 && !levels && !rail && field) return focus(field);
  focus(rows[(index + (next ? 1 : -1) + rows.length) % rows.length]);
}

export function ModelPicker({ anchor, align = "end", agent, models, efforts, current, start, launch = false, onPick, onCustom,
  onClose, children, describedBy, footer }: PickerProps) {
  const t = useT();
  const hasModels = models.length > 0;
  const hasEfforts = efforts.length > 0 || (launch && !!current.effort);
  const storageKey = favoriteKey(useMachineId(), agent);
  const selectedName = current.model ? reportedModelName(current.model, models).text : agent ? agentDisplayName(agent) : null;
  const surface = useRef<HTMLDivElement>(null);
  const [surfaceNode, setSurfaceNode] = useState<HTMLDivElement | null>(null);
  const setSurface = useCallback((node: HTMLDivElement | null) => {
    surface.current = node;
    setSurfaceNode(node);
  }, []);
  const sheet = useMediaQuery(SHEET_QUERY);
  const pressedScrim = useRef(false);
  // the side is told by the anchor alone, never by the menu's height: a list that opens in it cannot move it across
  const [side] = useState<"top" | "bottom">(() => {
    const rect = anchor.getBoundingClientRect();
    const safe = safeAreaInsets();
    const roomAbove = rect.top - POPOVER_GAP - (safe.top + POPOVER_EDGE);
    const roomBelow = window.innerHeight - safe.bottom - POPOVER_EDGE - (rect.bottom + POPOVER_GAP);
    return roomAbove >= roomBelow ? "top" : "bottom";
  });
  usePhoneSheetBack(onClose);
  useSheetSwipe(surface, sheet ? onClose : null);

  useCloseWhenAnchorHidden(anchor, onClose, !sheet);

  const initialFocus = useCallback((): HTMLElement | boolean => {
    const panel = surface.current;
    if (!panel) return false;
    if (start === "effort") return panel.querySelector<HTMLElement>(ACTIVE_EFFORT) ?? panel;
    // Do not summon the phone keyboard until the user explicitly taps Search.
    const field = start === "search" && !sheet && !window.matchMedia?.("(pointer: coarse)").matches
      ? panel.querySelector<HTMLElement>("input") : null;
    return field ?? panel.querySelector<HTMLElement>(ACTIVE_MODEL) ?? panel.querySelector<HTMLElement>(ACTIVE_EFFORT)
      ?? panel.querySelector<HTMLElement>(".composer-model-retry") ?? panel;
  }, [start, sheet]);
  useLayoutEffect(() => {
    if (surfaceNode === null) return;
    if (document.activeElement && surfaceNode.contains(document.activeElement)) return;
    const target = initialFocus();
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  }, [surfaceNode, initialFocus]);
  useLayoutEffect(() => () => {
    if (!typeAheadFocused() && anchor.isConnected) anchor.focus({ preventScroll: true });
  }, [anchor]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // while a word is being composed in the field, Escape is the input method's own
      if (event.key !== "Escape" || isImeComposingKey(event)) return;
      event.stopPropagation();
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const onBlur = (event: FocusEvent<HTMLDivElement>): void => {
    const next = event.relatedTarget as Node | null;
    if (next && (surface.current?.contains(next) || anchor.contains(next))) return;
    onClose();
  };

  // Launch controls can present the new model's levels immediately. A live pick is one
  // independent request, confirmed by the agent before another change may be offered.
  const follow = useRef(false);
  const pick = (change: ModelChange) => {
    const same = "model" in change ? current.model === change.model : current.effort === change.effort;
    if (same) { onClose(); return; }
    if (launch && "model" in change) follow.current = true;
    else onClose();
    onPick(change);
  };
  useLayoutEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    const level = surface.current?.querySelector<HTMLElement>(ACTIVE_EFFORT);
    if (level) level.focus({ preventScroll: true });
    else onClose();
  }, [current.model, onClose]);

  const body = (
    <>
      {children}
      {(hasModels || hasEfforts) && <div className={cn("picker-columns", hasModels && hasEfforts && "has-effort-column", models.length > 7 && "is-long")}>
        {hasModels && <ModelChoices key={storageKey} storageKey={storageKey} agent={agent} choices={models} current={current.model} onPick={(model) => pick({ model })}
          onCustom={onCustom ? () => { onClose(); onCustom(); } : undefined} />}
        {hasEfforts && <EffortChoices efforts={efforts} current={current.effort} modelName={selectedName} allowDefault={launch}
          onPick={(effort) => pick({ effort })} />}
      </div>}
      {footer && <p className="composer-model-foot">{footer}</p>}
    </>
  );
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => moveFocus(event, sheet);
  // a press keeps the focus where it is, but for the field and the words said, whose words can be selected
  const keepFocus = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const on = event.target as HTMLElement;
    if (on.tagName !== "INPUT" && on.closest(".composer-model-refused, .composer-model-note") === null) event.preventDefault();
  };
  if (sheet) {
    return (
      <Dialog.Root
        open
        modal="trap-focus"
        disablePointerDismissal
        onOpenChange={(nextOpen, details) => {
          if (nextOpen) return;
          if (details.reason === "escape-key" && isImeComposingKey(details.event)) {
            details.cancel();
            return;
          }
          onClose();
        }}
      >
        <Dialog.Portal>
          <Dialog.Viewport
            className="modal-scrim z-[calc(var(--z-modal)+4)]"
            onPointerDown={(event) => { pressedScrim.current = event.target === event.currentTarget; }}
            onMouseDown={(event) => { if (event.target === event.currentTarget) event.preventDefault(); }}
            onClick={(event) => { if (event.target === event.currentTarget && pressedScrim.current) onClose(); }}
          >
            <Dialog.Popup
              ref={setSurface}
              className="modal row-sheet composer-model-menu max-h-[calc(100%-var(--space-6))] focus:outline-none"
              role="dialog"
              aria-modal="true"
              tabIndex={-1}
              aria-label={t("Model and reasoning")}
              aria-describedby={describedBy}
              initialFocus={initialFocus}
              finalFocus={false}
              onKeyDown={onKeyDown}
              onMouseDown={keepFocus}
            >
              <span className="row-sheet-grip" aria-hidden="true" />
              {body}
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }
  return (
    <UiPopover
      open
      manageBack={false}
      onOpenChange={(nextOpen, details) => {
        if (nextOpen) return;
        if (details.reason === "outside-press") {
          const target = details.event?.target as Node | null;
          if (target && anchor.contains(target)) {
            details.cancel();
            return;
          }
        }
        if (details.reason === "escape-key") {
          if (isImeComposingKey(details.event)) {
            details.cancel();
            return;
          }
          details.event.stopPropagation();
          details.event.preventDefault();
        }
        onClose();
      }}
    >
      <UiPopoverContent
        ref={setSurface}
        anchor={anchor}
        side={side}
        align={align}
        sideOffset={POPOVER_GAP}
        overModal={anchor.closest('[role="dialog"]') !== null}
        constrainHeight
        collisionAvoidance={{ side: "none", align: "shift", fallbackAxisSide: "none" }}
        role="dialog"
        tabIndex={-1}
        aria-label={t("Model and reasoning")}
        aria-describedby={describedBy}
        initialFocus={initialFocus}
        finalFocus={false}
        className="menu composer-model-menu max-w-[calc(100vw-var(--space-4))] p-0 focus:outline-none"
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        onMouseDown={keepFocus}
      >
        {body}
      </UiPopoverContent>
    </UiPopover>
  );
}
