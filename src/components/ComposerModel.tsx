/**
 * The composer's model switch. The panel it opens (ModelMenu) is adapted from T3 Code's model picker:
 * apps/web/src/components/chat/ModelPickerContent.tsx, ModelListRow.tsx, ComposerModelEffort.tsx and
 * ProviderModelPicker.tsx (MIT, Copyright (c) 2026 T3 Tools Inc.; THIRD_PARTY_NOTICES.md).
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, LoaderCircle, Search, TriangleAlert } from "lucide-react";

import "./ComposerModel.css";

import type { ConversationMetadata } from "../../shared/protocol.ts";
import type { PaneModelChoice, PaneModelEffort, PaneModelState, PaneModelVia } from "../../shared/pane-model.ts";
import { AgentMark } from "./AgentMark.tsx";
import { useRowMenuPosition } from "./useRowMenuPosition.ts";
import { ApiError } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import { modelLabel, modelMakerMark, type ModelLabel } from "../lib/modelName.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { typeAheadFocused } from "../lib/typeAhead.ts";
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

/** The id a conversation will give the model an agent answered with: OmO names a model `<provider>/<id>` (server/agent-tools/drivers/omo-model.ts) and its conversation reports that id alone; any other agent's id is the same in both. */
const conversationId = (via: PaneModelVia, id: string | null): string | null => via === "omo" && id !== null && id.includes("/") ? id.slice(id.indexOf("/") + 1) : id;
type Phase = { kind: "idle" } | { kind: "changing"; of: "model" | "effort" } | { kind: "failed"; reason: string };

/**
 * The model controls of the pane's agent (GET /api/pane/model), read again whenever what the pane reports of it may
 * have moved, and the model and effort the pill shows: what the agent answered a change with, until the conversation
 * reports something else or the pane runs another agent, then the conversation's, else the agent's own answer (an ACP
 * child's conversation names none). What the agent answered is held by the id the conversation gives that model, which
 * OmO's agent spells another way (`<provider>/<id>`), and a change of level answers for the level alone: one model
 * then has one name on the pill, before the conversation reports the change and after.
 *
 * An agent that takes no change says so (404 `no_model_control`), and its pill is words alone. A read that failed says
 * nothing of the pane: what this pane's agent listed last stands until a read answers, so the button and an open panel
 * do not leave on one lost answer; a first read that failed leaves the words alone, as before Ovis could change any.
 */
export function usePaneModel(paneId: string, agent: string | null, metadata: ConversationMetadata | null | undefined, enabled: boolean, status: unknown) {
  const { fetchPaneModel, changePaneModel } = useMachineApi();
  const [lists, setLists] = useState<{ pane: string; agent: string | null; state: PaneModelState } | null>(null);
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

  useEffect(() => {
    if (!enabled) { setLists(null); return; }
    const controller = new AbortController();
    const sent = changes.current;
    fetchPaneModel(paneId, controller.signal).then(
      (next) => { if (!controller.signal.aborted && sent === changes.current) setLists({ pane: paneId, agent, state: next }); },
      (error: unknown) => { if (!controller.signal.aborted && error instanceof ApiError && error.code === "no_model_control") setLists(null); },
    );
    return () => controller.abort();
  }, [fetchPaneModel, paneId, agent, enabled, reported, status, again]);
  // what one pane's agent listed is never another's
  const state = lists !== null && lists.pane === paneId && lists.agent === agent ? lists.state : null;

  const change = (wanted: Change): void => {
    // one change at a time: a second choice made while the agent has not answered the first is not sent
    if (phase.kind === "changing") return;
    setPhase({ kind: "changing", of: "model" in wanted ? "model" : "effort" });
    changes.current += 1;
    const moved = () => now.current.paneId !== paneId || now.current.agent !== agent;
    changePaneModel({ pane_id: paneId, ...wanted }).then((after) => {
      if (moved()) { setPhase({ kind: "idle" }); return; }
      setLists({ pane: paneId, agent, state: after });
      const confirmed = conversationId(after.via, after.current.model);
      setAnswered((before) => ({ effort: after.current.effort, reported,
        model: "model" in wanted ? confirmed : before !== null && before.reported === reported && before.model !== null ? confirmed ?? before.model : null }));
      setPhase(after.applied ? { kind: "idle" } : { kind: "failed", reason: "" });
    }, (error: unknown) => {
      if (moved()) { setPhase({ kind: "idle" }); setAgain((count) => count + 1); return; }
      const { message, detail } = userErrorMessage(error);
      setPhase({ kind: "failed", reason: detail ?? message });
      setAgain((count) => count + 1);
    });
  };

  const settle = useCallback(() => setPhase((now) => now.kind === "failed" ? { kind: "idle" } : now), []);

  const told = { model: metadata?.model ?? state?.current.model ?? null, effort: metadata?.reasoning_effort ?? state?.current.effort ?? null };
  const held = answered !== null && answered.reported === reported ? answered : null;
  const shown = held === null ? told
    : { model: held.model === null || sameModel(held.model, told.model) ? told.model : held.model, effort: held.effort };
  return { agent, state, phase, shown, change, settle };
}

/** The models the panel lists: the agent's own and, before them, the one it runs where its list does not name it, by its id. */
function listedModels(state: PaneModelState): readonly PaneModelChoice[] {
  const running = state.current.model;
  return running === null || state.models.some((choice) => choice.id === running) ? state.models : [{ id: running, label: running }, ...state.models];
}

interface ModelSwitchProps {
  control: ReturnType<typeof usePaneModel>;
  /** the name the pill draws `control.shown.model` by, which the levels' head repeats; null where it draws none */
  name: string | null;
  children: ReactNode;
}

/**
 * The pill's model and level. Where the pane's agent lists what it can run (`control.state`), they are the button
 * below; in any other pane, until the agent has answered, and where its lists leave nothing to choose (no second
 * model, no second level), they are the words alone, with nothing to press.
 */
export function ModelSwitch({ control, name, children }: ModelSwitchProps) {
  const t = useT();
  const { state } = control;
  return state === null || (listedModels(state).length < 2 && state.efforts.length < 2)
    ? <span className="composer-model-info" aria-label={t("Model and reasoning")}>{children}</span>
    : <ModelButton control={control} name={name} state={state}>{children}</ModelButton>;
}

/** how long a change is out before its spinner is drawn: the agent mostly answers within a frame or two, and a glyph that came and went then would only flicker */
const SPINNER_AFTER_MS = 1000;

/**
 * The model and the level as a button, which opens the panel below. While a change is out it says so (its title, and
 * words that are read) and opens nothing, since a second choice would not be sent, as T3 Code's picker stays shut
 * while it is disabled; the spinner is drawn once the change has been out about a second, as the header names a lost
 * connection only past one, or at once when the busy button is pressed, so that press is answered. After a change the
 * agent refused it opens the panel with the cause said in it, as this
 * app's row menu says what a row waits for, since a touch has no tooltip to read it from; the alert is settled as that
 * panel closes.
 */
function ModelButton({ control, name, state, children }: ModelSwitchProps & { state: PaneModelState }) {
  const t = useT();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { phase, change, settle } = control;
  const close = useCallback(() => { setOpen(false); settle(); }, [settle]);
  const drawn = control.shown.model !== null && name !== null ? { id: control.shown.model, name } : null;

  const changing = phase.kind === "changing";
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!changing) { setSlow(false); return; }
    const timer = window.setTimeout(() => setSlow(true), SPINNER_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [changing]);
  const refused = phase.kind === "failed" ? phase.reason || t("The agent did not take that choice") : null;
  const says = phase.kind === "changing" ? phase.of === "model" ? t("Changing the model…") : t("Changing the reasoning level…") : refused;
  return (
    <>
      <button ref={anchor} type="button" className={`composer-model-info composer-model-switch${refused === null ? "" : " is-failed"}`}
        aria-haspopup="dialog" aria-expanded={open} aria-busy={changing || undefined} aria-disabled={changing || undefined} title={says ?? t("Change the model")}
        onClick={() => { if (changing) setSlow(true); else if (open) close(); else setOpen(true); }}>
        {children}
        <span className="composer-model-switch-glyph" aria-hidden="true">
          {changing && slow ? <LoaderCircle className="composer-model-switch-spinner" /> : refused === null ? <ChevronDown /> : <TriangleAlert />}
        </span>
        {says !== null && <span className="visually-hidden">{says}</span>}
      </button>
      {open && anchor.current && <ModelMenu anchor={anchor.current} agent={control.agent} state={state} drawn={drawn} refused={refused} onChange={change} onClose={close} />}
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
  /** the pane's agent, whose mark every model's row starts with */
  agent: string | null;
  state: PaneModelState;
  /** the model the pill draws, by the id it has for it and the name it draws */
  drawn: { id: string; name: string } | null;
  /** why the agent did not take the last change, said over the lists; null where it took it */
  refused: string | null;
  onChange: (wanted: Change) => void;
  onClose: () => void;
}

/**
 * What the pill opens, as one panel, drawn as T3 Code draws its model picker: the models under a field that filters
 * them, each row the agent's mark, the name and a check after the name of the one the agent runs; and, where the agent
 * reports any, the reasoning levels in a column beside them, under a head that names the model they are of, with a
 * check on the level in force and Default on the one the agent names as that model's own. A model the agent runs
 * without listing it stands first, by its id, so the check is always on a row. What is already in force is picked
 * without a request. The panel hangs from its edge at the pill (useRowMenuPosition's pinned) and nothing typed or
 * picked in it changes its size, so what was pressed stays under the pointer.
 */
function ModelMenu({ anchor, agent, state, drawn, refused, onChange, onClose }: ModelMenuProps) {
  const t = useT();
  const id = useId();
  const surface = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  // the lists a hand has moved (a wheel, a finger, the arrows): they stay where they were put
  const moved = useRef(new WeakSet<HTMLElement>());
  const byHand = (on: Element): void => {
    const list = on.closest<HTMLElement>(".composer-model-rows");
    if (list !== null) moved.current.add(list);
  };
  const offered = listedModels(state);
  // a model in force past the fold opens the list whole: its check is what the list is opened to see
  const [whole, setWhole] = useState(() => offered.findIndex((choice) => choice.id === state.current.model) >= SHOWN);
  const revealed = useRef(false);
  usePhoneSheetBack(onClose);
  const place = useRowMenuPosition({ anchor, surface, align: "end", sheet: false, pinned: true, onClose });

  const terms = query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const matches = terms.length === 0 ? offered : offered.filter((choice) => {
    const words = `${choice.label}\n${choice.id}`.toLocaleLowerCase();
    return terms.every((term) => words.includes(term));
  });
  const long = offered.length > SHOWN + 1;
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
      (field ?? panel?.querySelector<HTMLElement>('[role="menu"] [tabindex="0"]'))?.focus({ preventScroll: true });
    });
  }, []);
  useLayoutEffect(() => () => {
    if (!typeAheadFocused() && anchor.isConnected) anchor.focus({ preventScroll: true });
  }, [anchor]);
  // a list with what is in force outside its box (whole, a phone's shorter box, a screen too short for it) is shown
  // from that row: once the panel has its place, which is what cuts a list on a short screen, and again whenever a
  // list's box changes size (a phone's keyboard squeezes the lists), unless a hand has moved the list since
  const placed = place !== null;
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
    const onPointer = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (!surface.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
    };
  }, [anchor, onClose]);

  // Tab goes from part to part; the arrows, Home and End move within one. The field is the models' first stop: Down
  // leaves it for the first row and Up from that row comes back, and its other keys stay the text's own
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const from = event.target as HTMLElement;
    const part = from.closest<HTMLElement>(PARTS);
    if (part === null || event.nativeEvent.isComposing) return;
    if (event.key === "Tab") {
      // the browser's own Tab would stop at a list's checked row on the way out of that list: the next part's stop takes
      // the focus instead, and past the last part Tab leaves the panel
      const parts = [...(surface.current?.querySelectorAll<HTMLElement>(PARTS) ?? [])];
      const stop = parts[parts.indexOf(part) + (event.shiftKey ? -1 : 1)]?.querySelector<HTMLElement>('input, [tabindex="0"]');
      if (!stop) return;
      event.preventDefault();
      stop.focus();
      return;
    }
    const field = from.tagName === "INPUT";
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (field ? step !== 1 : step === 0 && event.key !== "Home" && event.key !== "End") return;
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

  // the model the levels are of. Where it is the one the pill draws (a conversation spells an agent's `<provider>/<id>`
  // without its provider), the head repeats the pill's name for it, as T3 Code's head repeats its trigger's; else it is
  // the name the agent lists it by, or the id the agent gave where its list has no such model
  const current = state.current.model;
  const running = current === null ? null
    : drawn !== null && sameModel(current, drawn.id) ? drawn.name
    : offered.find((choice) => choice.id === current)?.label ?? null;

  const rows = (which: "model" | "effort", choices: readonly PaneModelEffort[]): ReactNode => {
    const chosen = state.current[which];
    const home = Math.max(0, choices.findIndex((choice) => choice.id === chosen));
    return choices.map((choice, index) => {
      const checked = choice.id === chosen;
      const mark = which === "model" ? modelMakerMark(choice.id) ?? agent : null;
      return (
        <button key={choice.id} type="button" role="menuitemradio" aria-checked={checked} tabIndex={index === home ? 0 : -1} title={choice.label}
          // a model with no name but its id is drawn as the pill draws one, in the identifier face
          className={`menu-item${which === "model" && choice.label === choice.id ? " is-id" : ""}`}
          onClick={() => { onClose(); if (!checked) onChange(which === "model" ? { model: choice.id } : { effort: choice.id }); }}>
          {/* each row draws its model's maker (an agent such as OmO runs several makers' models), else the pane's own
              agent; the name beside it says which model it is, so the mark is read on none */}
          {mark !== null && <span className="composer-model-mark" aria-hidden="true"><AgentMark agent={mark} size={16} /></span>}
          <span className="menu-item-main">{choice.label}</span>
          {/* on the level in force the check stands where Default would, and Default is still read */}
          {choice.default && <span className={`composer-model-default${checked ? " visually-hidden" : ""}`}>{t("Default")}</span>}
          {checked && <Check className="composer-model-check" aria-hidden="true" />}
        </button>
      );
    });
  };

  return createPortal(
    <div ref={surface} className="menu composer-model-menu" role="dialog" aria-label={t("Model and reasoning")} aria-describedby={refused === null ? undefined : `${id}-refused`} style={place ?? { visibility: "hidden" }}
      // a press keeps the focus where it is, but for the field and the cause, whose words can be selected
      onKeyDown={onKeyDown} onBlur={onBlur} onWheel={(event) => byHand(event.target as Element)} onTouchMove={(event) => byHand(event.target as Element)} onMouseDown={(event) => { const on = event.target as HTMLElement; if (on.tagName !== "INPUT" && on.closest(".composer-model-refused") === null) event.preventDefault(); }}>
      {/* the cause describes the panel: it is read as the panel opens, and stands over both lists. It takes the focus a
          press gives it (and no Tab), so selecting its words does not close the panel */}
      {refused !== null && <p id={`${id}-refused`} className="composer-model-refused" tabIndex={-1}><TriangleAlert aria-hidden="true" /><span>{refused}</span></p>}
      <div className="composer-model-parts">
        {offered.length > 0 && (
          <div className="composer-model-models" style={room}>
            <label className="composer-model-search">
              <Search aria-hidden="true" />
              <input type="search" className="input" value={query} placeholder={t("Search models…")} aria-label={t("Search models…")} aria-controls={`${id}-models`}
                autoComplete="off" spellCheck={false} onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  const first = terms.length > 0 && event.key === "Enter" && !event.nativeEvent.isComposing ? models[0] : undefined;
                  if (first === undefined) return;
                  event.preventDefault();
                  onClose();
                  if (first.id !== state.current.model) onChange({ model: first.id });
                }} />
            </label>
            {models.length === 0
              ? <p id={`${id}-models`} className="composer-model-rows composer-model-none" role="status">{t("No matches")}</p>
              : (
                <div id={`${id}-models`} className="composer-model-rows" role="menu" aria-label={t("Model")}>
                  {rows("model", models)}
                  {folded && (
                    <button type="button" role="menuitem" tabIndex={-1} className="menu-item composer-model-more" onClick={(event) => showAll(event.currentTarget)}>
                      <span className="menu-item-main">{t("Show more")}</span>
                    </button>
                  )}
                </div>
              )}
          </div>
        )}
        {state.efforts.length > 0 && (
          <div className="composer-model-efforts" style={{ "--effort-count": state.efforts.length } as CSSProperties}>
            <div className="composer-model-head">
              <span id={`${id}-effort`}>{t("Reasoning")}</span>
              {running !== null && <span className="composer-model-head-model" title={running}>{running}</span>}
            </div>
            <div className="composer-model-rows" role="menu" aria-labelledby={`${id}-effort`}>{rows("effort", state.efforts)}</div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
