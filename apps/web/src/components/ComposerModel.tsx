/**
 * The composer's model switch. The panel it opens (ModelMenu) is adapted from T3 Code's model picker:
 * apps/web/src/components/chat/ModelPickerContent.tsx, ModelListRow.tsx, ComposerModelEffort.tsx and
 * ProviderModelPicker.tsx (MIT, Copyright (c) 2026 T3 Tools Inc.; THIRD_PARTY_NOTICES.md).
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, LoaderCircle, RotateCw, Search, TriangleAlert } from "lucide-react";

import "./ComposerModel.css";

import type { ConversationMetadata } from "../../../../packages/protocol/protocol.ts";
import type { PaneModelChoice, PaneModelState, PaneModelVia } from "../../../../packages/protocol/pane-model.ts";
import { AgentMark } from "./AgentMark.tsx";
import { useRowMenuPosition } from "./useRowMenuPosition.ts";
import { ApiError } from "@ovis/sdk/host";
import { useT } from "../lib/i18n.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import { modelLabel, modelMakerMark, type ModelLabel } from "../lib/modelName.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { SHEET_QUERY, useSheetSwipe } from "../lib/sheets.ts";
import { typeAheadFocused } from "../lib/typeAhead.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { userErrorMessage } from "../lib/userError.ts";

type Change = { model: string } | { effort: string };

/** Whether the id an agent gives a model and the one a conversation reports are one model's: the same, or the agent's `<provider>/<id>` (OmO's) and that id alone. */
const sameModel = (agents: string | null, conversations: string | null): boolean => agents !== null && conversations !== null && (agents === conversations || agents.endsWith(`/${conversations}`));

/**
 * The name the pill draws a model by that the agent does not list under the id the conversation reports: the name
 * known for that id for certain (modelLabel), else the name the agent lists the model by where it spells it with a
 * provider before the id (OmO's) and lists one such model alone, else the id as received. No name is guessed.
 */
export function reportedModelName(id: string, offered: readonly PaneModelChoice[]): ModelLabel {
  const known = modelLabel(id);
  if (known.named) return known;
  const spelled = offered.filter((choice) => sameModel(choice.id, id));
  return spelled.length === 1 ? { text: spelled[0]!.label, named: spelled[0]!.label !== id } : known;
}

/** The id a conversation will give the model an agent answered with: OmO and a plain pi name a model `<provider>/<id>` (apps/host/pane-models/omo-model.ts, pi-model.ts) and their conversation reports that id alone; any other agent's id is the same in both. */
const conversationId = (via: PaneModelVia, id: string | null): string | null => (via === "omo" || via === "pi") && id !== null && id.includes("/") ? id.slice(id.indexOf("/") + 1) : id;
type Phase = { kind: "idle" } | { kind: "changing"; of: "model" | "effort" } | { kind: "failed"; reason: string };
/**
 * Why the pane has no lists to pick from: its agent is picked in its own terminal, which the server says with the
 * reason (404 `model_in_terminal`: omp, Copilot), or the first read failed and nothing of the agent is known yet.
 */
export type ModelTrouble = { kind: "terminal" | "unread"; reason: string };
/**
 * how long a change may be out before the pill stops waiting for it: the server answers an agent's own refusal at once,
 * and Claude Code's confirmation within 8 s of the command being typed
 */
export const CHANGE_DEADLINE_MS = 15_000;

/**
 * The model controls of the pane's agent (GET /api/pane/model), read again whenever what the pane reports of it may
 * have moved, and the model and effort the pill shows: what the agent answered a change with, until the conversation
 * reports something else or the pane runs another agent, then the conversation's, else the agent's own answer. What
 * the agent answered is held by the id the conversation gives that model, which OmO's agent spells another way
 * (`<provider>/<id>`), and a change of level answers for the level alone: one model then has one name on the pill,
 * before the conversation reports the change and after.
 *
 * An agent that takes no change says so (404 `no_model_control`), and its pill is words alone; one picked in its own
 * terminal says why (`model_in_terminal`), and the pill opens that reason. A read that failed says nothing of the pane:
 * what this pane's agent listed last stands until a read answers, so the button and an open panel do not leave on one
 * lost answer; a first read that failed is the `unread` trouble, which the panel offers to read again. A change the
 * agent has not answered within CHANGE_DEADLINE_MS is told as failed and read again; its answer, when it comes, still
 * stands.
 */
export function usePaneModel(paneId: string, agent: string | null, metadata: ConversationMetadata | null | undefined, enabled: boolean, status: unknown) {
  const { fetchPaneModel, changePaneModel } = useMachineApi();
  const t = useT();
  const [lists, setLists] = useState<{ pane: string; agent: string | null; state: PaneModelState } | null>(null);
  const [troubled, setTroubled] = useState<{ pane: string; agent: string | null; trouble: ModelTrouble } | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  /** what the agent answered the last change with; `model` is the model a change of model confirmed, kept through later changes of level, null before one */
  const [answered, setAnswered] = useState<{ effort: string | null; model: string | null; reported: string } | null>(null);
  const reported = `${paneId}\0${agent ?? ""}\0${metadata?.model ?? ""}\0${metadata?.reasoning_effort ?? ""}`;
  const [again, setAgain] = useState(0);
  /** counts the changes sent: a read that went out before one would put back what the change replaced */
  const changes = useRef(0);
  /** the pane and agent the pill shows now: a change's answer that comes back after either moved is not theirs */
  const now = useRef({ paneId, agent });
  now.current = { paneId, agent };
  /** counts the changes the agent answered: a read that went out before one landed would put back what it replaced */
  const landed = useRef(0);
  // another pane or agent starts with nothing out: a change still out for the one before is no longer waited for
  useEffect(() => {
    changes.current += 1;
    setPhase({ kind: "idle" });
  }, [paneId, agent]);

  useEffect(() => {
    if (!enabled) { setLists(null); setTroubled(null); return; }
    const controller = new AbortController();
    const sent = changes.current, seen = landed.current;
    fetchPaneModel(paneId, controller.signal).then(
      (next) => { if (!controller.signal.aborted && sent === changes.current && seen === landed.current) { setLists({ pane: paneId, agent, state: next }); setTroubled(null); } },
      (error: unknown) => {
        // a failed read that went out before a change, or before one landed, says nothing of what the change left
        if (controller.signal.aborted || sent !== changes.current || seen !== landed.current) return;
        const code = error instanceof ApiError ? error.code : null;
        if (code === "no_model_control" || code === "model_in_terminal") {
          setLists(null);
          setTroubled(code === "model_in_terminal" ? { pane: paneId, agent, trouble: { kind: "terminal", reason: (error as ApiError).detail } } : null);
          return;
        }
        const { message, detail } = userErrorMessage(error);
        setTroubled({ pane: paneId, agent, trouble: { kind: "unread", reason: detail ?? message } });
      },
    );
    return () => controller.abort();
  }, [fetchPaneModel, paneId, agent, enabled, reported, status, again]);
  // what one pane's agent listed is never another's
  const state = lists !== null && lists.pane === paneId && lists.agent === agent ? lists.state : null;
  const ours = troubled !== null && troubled.pane === paneId && troubled.agent === agent ? troubled.trouble : null;
  // a failed read is trouble only while nothing of this agent was read: lists read before stand
  const trouble = ours?.kind === "unread" && state !== null ? null : ours;

  const change = (wanted: Change): void => {
    // one change at a time: a second choice made while the agent has not answered the first is not sent
    if (state === null || phase.kind === "changing") return;
    setPhase({ kind: "changing", of: "model" in wanted ? "model" : "effort" });
    changes.current += 1;
    const mine = changes.current;
    // an answer that comes after the deadline, once a newer change went out, is that one's to tell no longer
    const superseded = () => changes.current !== mine;
    const moved = () => now.current.paneId !== paneId || now.current.agent !== agent;
    // the request is not cut (a write is never aborted here): the pill only stops waiting for it
    const late = window.setTimeout(() => {
      if (moved() || superseded()) return;
      setPhase((was) => was.kind === "changing" ? { kind: "failed", reason: t("The agent did not answer in time. Check its terminal.") } : was);
      setAgain((count) => count + 1);
    }, CHANGE_DEADLINE_MS);
    const { binding } = state;
    changePaneModel({ pane_id: paneId, ...wanted, ...(binding !== undefined && { binding }) }).finally(() => window.clearTimeout(late)).then((after) => {
      if (superseded()) return;
      if (moved()) { setPhase({ kind: "idle" }); return; }
      landed.current += 1;
      setLists({ pane: paneId, agent, state: after });
      const confirmed = conversationId(after.via, after.current.model);
      setAnswered((before) => ({ effort: after.current.effort, reported,
        model: "model" in wanted ? confirmed : before !== null && before.reported === reported && before.model !== null ? confirmed ?? before.model : null }));
      setPhase(after.applied ? { kind: "idle" } : { kind: "failed", reason: "" });
    }, (error: unknown) => {
      if (superseded()) return;
      if (moved()) { setPhase({ kind: "idle" }); setAgain((count) => count + 1); return; }
      const { message, detail } = userErrorMessage(error);
      setPhase({ kind: "failed", reason: detail ?? message });
      setAgain((count) => count + 1);
    });
  };

  const settle = useCallback(() => setPhase((now) => now.kind === "failed" ? { kind: "idle" } : now), []);
  const readAgain = useCallback(() => setAgain((count) => count + 1), []);

  const told = { model: metadata?.model ?? state?.current.model ?? null, effort: metadata?.reasoning_effort ?? state?.current.effort ?? null };
  const held = answered !== null && answered.reported === reported ? answered : null;
  const shown = held === null ? told
    : { model: held.model === null || sameModel(held.model, told.model) ? told.model : held.model, effort: held.effort };
  return { agent, state, trouble, phase, shown, change, settle, readAgain };
}

/** The models the panel lists: the agent's own and, before them, the one it runs where its list does not name it, by its id. */
function listedModels(state: PaneModelState): readonly PaneModelChoice[] {
  const running = state.current.model;
  return running === null || state.models.some((choice) => choice.id === running) ? state.models : [{ id: running, label: running }, ...state.models];
}

/**
 * The name each row draws its model by: the listed name without "Claude " where the row's mark is Claude's and says it
 * already ("Claude Opus 4.7" reads "Opus 4.7", as the pill names it), unless another row would then read the same.
 */
export function rowNames(choices: readonly PaneModelChoice[]): Map<string, string> {
  const short = choices.map((choice) => modelMakerMark(choice.id) === "claude" && /^Claude \S/u.test(choice.label) ? choice.label.slice("Claude ".length) : choice.label);
  return new Map(choices.map((choice, index) => [choice.id, short.filter((name) => name === short[index]).length > 1 ? choice.label : short[index]!]));
}

interface ModelSwitchProps {
  control: ReturnType<typeof usePaneModel>;
  children: ReactNode;
}

/**
 * The pill's model and level. Where the pane's agent lists what it can run (`control.state`) and leaves something to
 * choose, or where there is something to say of it (`control.trouble`: it is picked in its own terminal, or its lists
 * could not be read), they are the button below; anywhere else, and until the agent has answered, the words alone.
 */
export function ModelSwitch({ control, children }: ModelSwitchProps) {
  const t = useT();
  const { state, trouble } = control;
  const choosable = state !== null && (listedModels(state).length > 1 || state.efforts.length > 1);
  return choosable || trouble !== null
    ? <ModelButton control={control}>{children}</ModelButton>
    : <span className="composer-model-info" aria-label={t("Model and reasoning")}>{children}</span>;
}

/** how long a change is out before its spinner is drawn: the agent mostly answers within a frame or two, and a glyph that came and went then would only flicker */
const SPINNER_AFTER_MS = 1000;

/**
 * The model and the level as a button, which opens the panel below. While a change is out it says so (its title, and
 * words that are read) and opens nothing, since a second choice would not be sent; the spinner is drawn once the change
 * has been out about a second, or at once when the busy button is pressed, so that press is answered. After a change
 * the agent refused, or a first read that failed, its glyph is the alert and the panel says why; the refusal is settled
 * as that panel closes.
 */
function ModelButton({ control, children }: ModelSwitchProps) {
  const t = useT();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { phase, change, settle, trouble } = control;
  const close = useCallback(() => { setOpen(false); settle(); }, [settle]);

  const changing = phase.kind === "changing";
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!changing) { setSlow(false); return; }
    const timer = window.setTimeout(() => setSlow(true), SPINNER_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [changing]);
  const refused = phase.kind === "failed" ? phase.reason || t("The agent did not take that choice") : null;
  const alert = refused !== null || trouble?.kind === "unread";
  const says = phase.kind === "changing" ? phase.of === "model" ? t("Changing the model…") : t("Changing the reasoning level…") : refused;
  return (
    <>
      <button ref={anchor} type="button" className={`composer-model-info composer-model-switch${alert ? " is-failed" : ""}`}
        aria-haspopup="dialog" aria-expanded={open} aria-busy={changing || undefined} aria-disabled={changing || undefined} title={says ?? trouble?.reason ?? t("Change the model")}
        // a pick left to the agent's terminal is read again as its panel opens: the agent may list its models by now
        onClick={() => { if (changing) setSlow(true); else if (open) close(); else { setOpen(true); if (trouble?.kind === "terminal") control.readAgain(); } }}>
        {children}
        <span className="composer-model-switch-glyph" aria-hidden="true">
          {changing && slow ? <LoaderCircle className="composer-model-switch-spinner" /> : alert ? <TriangleAlert /> : <ChevronDown />}
        </span>
        {says !== null && <span className="visually-hidden">{says}</span>}
      </button>
      {open && anchor.current && <ModelMenu anchor={anchor.current} agent={control.agent} state={control.state} trouble={trouble} refused={refused}
        onChange={change} onClose={close} onRetry={control.readAgain} />}
    </>
  );
}

/**
 * Shows a list with more rows than room from the row in force, where that row is not whole in its box: as near the
 * box's middle as it can stand whole, with the box's lower edge through the middle of a row, so a list that goes on
 * reads as going on. A list already shown from that row (`again`) is placed anew, since its box has changed.
 */
function showInForce(list: HTMLElement, again = false): void {
  const rows = [...list.querySelectorAll<HTMLElement>(".menu-item")];
  const row = rows.find((candidate) => candidate.getAttribute("aria-checked") === "true");
  const room = list.clientHeight;
  if (row === undefined || rows.length < 2 || list.scrollHeight <= room) return;
  const box = list.getBoundingClientRect().top;
  const at = (item: HTMLElement): number => item.getBoundingClientRect().top - box + list.scrollTop;
  const [first, pitch, top, height] = [at(rows[0]!), at(rows[1]!) - at(rows[0]!), at(row), row.offsetHeight];
  if (top >= list.scrollTop && top + height <= list.scrollTop + room && !(again && list.scrollTop > 0)) return;
  // the lower edges that cut a row through its middle stand a pitch apart: the one that puts the row mid-way, kept
  // between the first that leaves the row whole and the last that does
  const cut = (edge: number): number => (edge - first - height / 2) / pitch;
  const k = Math.max(Math.ceil(cut(top + height)), Math.min(Math.floor(cut(top + room)), Math.round(cut(top + height / 2 + room / 2))));
  list.scrollTop = Math.max(0, first + k * pitch + height / 2 - room);
}

/** the models a long list shows before Show more; a list one longer shows whole, where the row would hide one model */
const SHOWN = 6;
const PARTS = ".composer-model-models, .composer-model-efforts";

interface ModelMenuProps {
  anchor: HTMLElement;
  /** the pane's agent, whose mark a model's row starts with where the model's maker is not known */
  agent: string | null;
  state: PaneModelState | null;
  trouble: ModelTrouble | null;
  /** why the agent did not take the last change, said over the lists; null where it took it */
  refused: string | null;
  onChange: (wanted: Change) => void;
  onClose: () => void;
  onRetry: () => void;
}

/**
 * What the pill opens: one column, as T3 Code's picker without its provider rail. The models first, each row its
 * maker's mark, its name and, on the model in force, the check and the row's own highlight; a search field over them
 * only where the list is long enough to need one (more than seven), with Show more past the sixth. Under them the
 * reasoning levels as one segmented row, the level in force chosen. Over the lists the cause of a refused change, or
 * why there are none (picked in the agent's terminal, or a read that failed, with Try again); under them, for Claude
 * Code, that it keeps the pick for its new sessions too. A popover hanging from the pill (useRowMenuPosition's pinned)
 * on a wide screen, the app's bottom sheet on a phone. What is already in force is picked without a request.
 */
function ModelMenu({ anchor, agent, state, trouble, refused, onChange, onClose, onRetry }: ModelMenuProps) {
  const t = useT();
  const id = useId();
  const surface = useRef<HTMLDivElement>(null);
  const sheet = useMediaQuery(SHEET_QUERY);
  const pressedScrim = useRef(false);
  const [query, setQuery] = useState("");
  // the lists a hand has moved (a wheel, a finger, the arrows): they stay where they were put
  const moved = useRef(new WeakSet<HTMLElement>());
  const byHand = (on: Element): void => {
    const list = on.closest<HTMLElement>(".composer-model-rows");
    if (list !== null) moved.current.add(list);
  };
  const offered = state === null ? [] : listedModels(state);
  const names = rowNames(offered);
  const current = state?.current ?? { model: null, effort: null };
  // a model in force past the fold opens the list whole: its check is what the list is opened to see
  const [whole, setWhole] = useState(() => offered.findIndex((choice) => choice.id === current.model) >= SHOWN);
  const revealed = useRef(false);
  usePhoneSheetBack(onClose);
  useSheetSwipe(surface, sheet ? onClose : null);
  const place = useRowMenuPosition({ anchor, surface, align: "end", sheet, pinned: true, onClose });

  const long = offered.length > SHOWN + 1;
  const terms = query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const matches = terms.length === 0 ? offered : offered.filter((choice) => {
    const words = `${choice.label}\n${choice.id}`.toLocaleLowerCase();
    return terms.every((term) => words.includes(term));
  });
  const folded = long && !whole && terms.length === 0;
  const models = folded ? matches.slice(0, SHOWN) : matches;
  // the rows' box: the list's own rows, or six and Show more with half a row to spare, which a list that scrolls there
  // is cut through (--model-long tells the box that its last row is half a one)
  const room = { "--model-count": long ? SHOWN + 1.5 : offered.length, "--model-long": long ? 1 : 0 } as CSSProperties;

  useEffect(() => {
    window.requestAnimationFrame(() => {
      const panel = surface.current;
      // a finger gets no keyboard it did not ask for: the field waits for a tap there
      const field = window.matchMedia?.("(pointer: coarse)").matches === true ? null : panel?.querySelector<HTMLElement>("input");
      // a panel with nothing to press (why the agent is picked in its terminal) takes the focus itself, so a sheet holds it
      (field ?? panel?.querySelector<HTMLElement>('[role="menu"] [tabindex="0"], .composer-model-retry') ?? panel)?.focus({ preventScroll: true });
    });
  }, []);
  useLayoutEffect(() => () => {
    if (!typeAheadFocused() && anchor.isConnected) anchor.focus({ preventScroll: true });
  }, [anchor]);
  // a list with what is in force outside its box (whole, a phone's shorter box, a screen too short for it) is shown
  // from that row: once the panel has its place, and again whenever the list's box changes size, unless a hand moved it
  const placed = sheet || place !== null;
  const none = models.length === 0;
  useLayoutEffect(() => {
    if (!placed) return;
    const lists = [...(surface.current?.querySelectorAll<HTMLElement>(".composer-model-rows") ?? [])];
    for (const list of lists) if (!moved.current.has(list)) showInForce(list);
    if (typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver((entries) => {
      for (const { target } of entries) if (!moved.current.has(target as HTMLElement)) showInForce(target as HTMLElement, true);
    });
    for (const list of lists) sizes.observe(list);
    return () => sizes.disconnect();
  }, [placed, none]);
  // a field emptied again leaves the models as they opened: shown from the model in force, wherever the list stood
  const filtering = terms.length > 0;
  useLayoutEffect(() => {
    const list = placed && !filtering ? surface.current?.querySelector<HTMLElement>(".composer-model-models > .composer-model-rows") : null;
    if (!list) return;
    moved.current.delete(list);
    showInForce(list);
  }, [placed, filtering]);
  // the model that takes Show more's place takes the focus it had
  useLayoutEffect(() => {
    if (!whole || !revealed.current) return;
    revealed.current = false;
    surface.current?.querySelectorAll<HTMLElement>('.composer-model-models [role="menuitemradio"]')[SHOWN]?.focus();
  }, [whole]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // while a word is being composed in the field, Escape is the input method's own
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      event.preventDefault();
      onClose();
    };
    // the popover goes on a press outside; the sheet is modal and goes on its scrim's click (below)
    const onPointer = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (!surface.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    if (!sheet) window.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
    };
  }, [anchor, onClose, sheet]);

  // Tab goes from part to part; within one the arrows (Left and Right too along the levels' row), Home and End move.
  // The field is the models' first stop: Down leaves it for the first row and Up from that row comes back
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const from = event.target as HTMLElement;
    const part = from.closest<HTMLElement>(PARTS);
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Tab") {
      // the browser's own Tab would stop at a list's checked row on the way out of that list: the next part's stop takes
      // the focus instead. Past the last part Tab leaves the popover; the sheet is modal, so there it comes round
      const panel = surface.current;
      const parts = [...(panel?.querySelectorAll<HTMLElement>(PARTS) ?? [])];
      const stops = [panel?.querySelector<HTMLElement>(".composer-model-retry") ?? null, ...parts.map((each) => each.querySelector<HTMLElement>('input, [tabindex="0"]'))]
        .filter((stop): stop is HTMLElement => stop !== null);
      const at = stops.findIndex((stop) => stop === from || (part !== null && stop.closest(PARTS) === part));
      const next = stops[at + (event.shiftKey ? -1 : 1)] ?? (sheet ? stops.at(event.shiftKey ? -1 : 0) : undefined);
      if (next === undefined && !sheet) return;
      event.preventDefault();
      next?.focus();
      return;
    }
    if (part === null) return;
    const field = from.tagName === "INPUT";
    const along = part.classList.contains("composer-model-efforts");
    const step = event.key === "ArrowDown" || (along && event.key === "ArrowRight") ? 1 : event.key === "ArrowUp" || (along && event.key === "ArrowLeft") ? -1 : 0;
    if (field ? event.key !== "ArrowDown" : step === 0 && event.key !== "Home" && event.key !== "End") return;
    const stops = [...part.querySelectorAll<HTMLElement>("button")];
    const at = stops.indexOf(from);
    const next = event.key === "Home" || field ? stops[0]
      : event.key === "End" ? stops.at(-1)
      : at + step < 0 ? part.querySelector<HTMLElement>("input") ?? stops.at(-1)
      : stops[(at + step) % stops.length];
    if (next === undefined) return;
    event.preventDefault();
    byHand(next);
    next.focus();
  };
  const onBlur = (event: FocusEvent<HTMLDivElement>): void => {
    const next = event.relatedTarget as Node | null;
    if (next && (surface.current?.contains(next) || anchor.contains(next))) return;
    onClose();
  };

  // a control that left with the focus on it would take the panel along (onBlur): what stays takes the focus first
  const showAll = (more: HTMLElement): void => {
    if (document.activeElement === more) {
      revealed.current = true;
      (more.previousElementSibling as HTMLElement | null)?.focus({ preventScroll: true });
    }
    setWhole(true);
  };

  const pick = (which: "model" | "effort", choice: PaneModelChoice): void => {
    onClose();
    if (choice.id !== current[which]) onChange(which === "model" ? { model: choice.id } : { effort: choice.id });
  };
  const home = (choices: readonly PaneModelChoice[], which: "model" | "effort"): number => Math.max(0, choices.findIndex((choice) => choice.id === current[which]));
  const modelRows = models.map((choice, index) => {
    const checked = choice.id === current.model;
    const mark = modelMakerMark(choice.id) ?? agent;
    const name = names.get(choice.id) ?? choice.label;
    return (
      <button key={choice.id} type="button" role="menuitemradio" aria-checked={checked} tabIndex={index === home(models, "model") ? 0 : -1} title={choice.label}
        // a model with no name but its id is drawn as the pill draws one, in the identifier face
        className={`menu-item${choice.label === choice.id ? " is-id" : ""}`} onClick={() => pick("model", choice)}>
        {/* each row draws its model's maker (an agent such as OmO runs several makers' models), else the pane's own
            agent; the name beside it says which model it is, so the mark is read on none */}
        {mark !== null && <span className="composer-model-mark" aria-hidden="true"><AgentMark agent={mark} size={16} /></span>}
        <span className="menu-item-main">{name}</span>
        {checked && <Check className="composer-model-check" aria-hidden="true" />}
      </button>
    );
  });
  const efforts = state?.efforts ?? [];
  const levelRows = efforts.map((choice, index) => {
    const checked = choice.id === current.effort;
    return (
      <button key={choice.id} type="button" role="menuitemradio" aria-checked={checked} tabIndex={index === home(efforts, "effort") ? 0 : -1}
        className={choice.default ? "is-default" : undefined} title={choice.default ? `${choice.label} · ${t("Default")}` : choice.label} onClick={() => pick("effort", choice)}>
        <span className="menu-item-main">{choice.label}</span>
        {/* the level the agent starts its model on: a dot under the word, and read */}
        {choice.default && <span className="composer-model-default visually-hidden">{t("Default")}</span>}
      </button>
    );
  });

  const body = (
    <>
      {/* the cause describes the panel: it is read as the panel opens, and stands over the lists. It takes the focus a
          press gives it (and no Tab), so selecting its words does not close the panel */}
      {refused !== null && <p id={`${id}-refused`} className="composer-model-refused" tabIndex={-1}><TriangleAlert aria-hidden="true" /><span>{refused}</span></p>}
      {trouble !== null && (
        <div className="composer-model-trouble">
          <p id={`${id}-trouble`} className={`composer-model-note${trouble.kind === "unread" ? " is-failed" : ""}`} tabIndex={-1}>
            {trouble.kind === "unread" && <TriangleAlert aria-hidden="true" />}
            <span>{trouble.kind === "unread" ? t("Could not read the agent's models: {reason}", { reason: trouble.reason }) : trouble.reason}</span>
          </p>
          {trouble.kind === "unread" && (
            <button type="button" className="menu-item composer-model-retry" onClick={() => { onClose(); onRetry(); }}>
              <RotateCw aria-hidden="true" /><span className="menu-item-main">{t("Try again")}</span>
            </button>
          )}
        </div>
      )}
      {offered.length > 0 && (
        <div className={`composer-model-models${long ? " is-long" : ""}`} style={room}>
          {long && (
            <label className="composer-model-search">
              <Search aria-hidden="true" />
              <input type="search" className="input" value={query} placeholder={t("Search models…")} aria-label={t("Search models…")} aria-controls={`${id}-models`}
                autoComplete="off" spellCheck={false} onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  const first = terms.length > 0 && event.key === "Enter" && !event.nativeEvent.isComposing ? models[0] : undefined;
                  if (first === undefined) return;
                  event.preventDefault();
                  pick("model", first);
                }} />
            </label>
          )}
          {models.length === 0
            ? <p id={`${id}-models`} className="composer-model-rows composer-model-none" role="status">{t("No matches")}</p>
            : (
              <div id={`${id}-models`} className="composer-model-rows" role="menu" aria-label={t("Model")}>
                {modelRows}
                {folded && (
                  <button type="button" role="menuitem" tabIndex={-1} className="menu-item composer-model-more" onClick={(event) => showAll(event.currentTarget)}>
                    <span className="menu-item-main">{t("Show more")}</span>
                  </button>
                )}
              </div>
            )}
        </div>
      )}
      {efforts.length > 0 && (
        <div className="composer-model-efforts">
          <span id={`${id}-effort`} className="composer-model-head">{t("Reasoning")}</span>
          <div className="segmented composer-model-levels" role="menu" aria-labelledby={`${id}-effort`}>{levelRows}</div>
        </div>
      )}
      {state?.via === "claude" && <p className="composer-model-foot">{t("Claude Code may also keep what you pick as its default for new sessions.")}</p>}
    </>
  );
  const described = refused !== null ? `${id}-refused` : trouble !== null ? `${id}-trouble` : undefined;
  // a press keeps the focus where it is, but for the field and the words said, whose words can be selected
  const keepFocus = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const on = event.target as HTMLElement;
    if (on.tagName !== "INPUT" && on.closest(".composer-model-refused, .composer-model-note") === null) event.preventDefault();
  };
  if (sheet) {
    return createPortal(
      <div className="modal-scrim" onPointerDown={(event) => { pressedScrim.current = event.target === event.currentTarget; }}
        onMouseDown={(event) => { if (event.target === event.currentTarget) event.preventDefault(); }}
        onClick={(event) => { if (event.target === event.currentTarget && pressedScrim.current) onClose(); }}>
        <div ref={surface} className="modal row-sheet composer-model-menu" role="dialog" aria-modal="true" tabIndex={-1} aria-label={t("Model and reasoning")} aria-describedby={described}
          onKeyDown={onKeyDown} onMouseDown={keepFocus} onTouchMove={(event) => byHand(event.target as Element)}>
          <span className="row-sheet-grip" aria-hidden="true" />
          {body}
        </div>
      </div>,
      document.body,
    );
  }
  return createPortal(
    <div ref={surface} className="menu composer-model-menu" role="dialog" tabIndex={-1} aria-label={t("Model and reasoning")} aria-describedby={described} style={place ?? { visibility: "hidden" }}
      onKeyDown={onKeyDown} onBlur={onBlur} onWheel={(event) => byHand(event.target as Element)} onTouchMove={(event) => byHand(event.target as Element)} onMouseDown={keepFocus}>
      {body}
    </div>,
    document.body,
  );
}
