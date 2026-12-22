/**
 * Model list, source rail and effort column adapted from T3 Code's ModelPickerContent,
 * ModelPickerSidebar, ModelListRow and ComposerModelEffort (MIT, Copyright (c) 2026 T3 Tools Inc.).
 * See THIRD_PARTY_NOTICES.md.
 */
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Layers, Pencil, RotateCcw, Search, Star, X } from "lucide-react";
import type { PaneModelChoice, PaneModelEffort } from "../../../../packages/protocol/pane-model.ts";
import { fallbackInitial } from "../lib/agentMark.ts";
import { useT } from "../lib/i18n.ts";
import { isImeComposingKey } from "../lib/ime.ts";
import { modelMakerMark, modelOptionText } from "../lib/modelName.ts";
import { filterModels, pickerCatalog, readFavorites, toggleFavorite, type ModelFilter } from "../lib/modelPicker.ts";
import { AgentMark } from "./AgentMark.tsx";
import { cn } from "./ui/cn.ts";
import { MENU_SEARCH_FOCUS_CLS } from "./ui/menuClasses.ts";

const SHOWN = 6;

/** Keep the checked row visible without scrolling the dialog or the underlying terminal. */
function showCurrent(list: HTMLElement) {
  const row = list.querySelector<HTMLElement>('[aria-checked="true"]');
  if (!row || list.scrollHeight <= list.clientHeight) return;
  const offset = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
  const space = list.clientHeight - row.offsetHeight;
  if (offset < 0 || offset > space) list.scrollTop += offset - Math.max(0, space / 2);
}

interface ChoicesProps {
  current: string | null;
  onPick: (id: string) => void;
}

interface ModelChoicesProps extends ChoicesProps {
  storageKey: string;
  agent: string | null;
  choices: readonly PaneModelChoice[];
  onCustom?: (() => void) | undefined;
}

export function ModelChoices({ storageKey, agent, choices, current, onPick, onCustom }: ModelChoicesProps) {
  const t = useT();
  const id = useId();
  const catalog = useMemo(() => pickerCatalog(choices), [choices]);
  const [favorites, setFavorites] = useState(() => readFavorites(storageKey));
  const [filter, setFilter] = useState<ModelFilter>(() =>
    current && favorites.has(current) && choices.some(({ id }) => id === current) ? "favorites" : "all");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const favoriteFilter = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const revealed = useRef(false);
  const searching = query.trim() !== "";
  const matches = filterModels(catalog.rows, filter, favorites, query);
  const showDefault = !!onCustom && filter === "all" && !searching;
  const active = matches.findIndex((choice) => choice.id === current);
  const folded = !expanded && !searching && filter === "all" && matches.length > SHOWN + 1 && active < SHOWN;
  const visible = folded ? matches.slice(0, SHOWN) : matches;
  const firstStop = active < 0 && showDefault;
  const canFilter = catalog.sources.length > 1;
  const sourceName = filter === "all" ? t("All models") : filter === "favorites" ? t("Favorites") : filter.name;
  const byHand = () => { moved.current = true; };

  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    moved.current = false;
    node.scrollTop = 0;
    if (searching) return;
    showCurrent(node);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => { if (!moved.current) showCurrent(node); });
    observer.observe(node);
    return () => observer.disconnect();
  }, [current, filter, query, searching]);

  useLayoutEffect(() => {
    if (!revealed.current) return;
    revealed.current = false;
    list.current?.querySelectorAll<HTMLElement>("[data-model-id]")[SHOWN]?.focus();
  }, [expanded]);

  const toggle = (modelId: string) => {
    // Removing the focused row in Favorites must not blur and dismiss the entire panel.
    if (filter === "favorites" && !searching) favoriteFilter.current?.focus({ preventScroll: true });
    setFavorites(toggleFavorite(storageKey, favorites, modelId));
  };
  const selected = (item: ModelFilter) => typeof item === "string" ? filter === item
    : typeof filter !== "string" && filter.name === item.name;
  const showRail = !searching && (catalog.rows.length > 1 || favorites.size > 0 || filter === "favorites");
  const sources: ModelFilter[] = ["all", "favorites", ...(canFilter ? catalog.sources : [])];
  return (
    <div className="picker-catalog">
      {showRail && (
        <div className="picker-sources" role="toolbar" aria-orientation="vertical" aria-label={t("Filter models")}>
          {sources.map((source) => {
            const label = source === "all" ? t("All models") : source === "favorites" ? t("Favorites") : source.name;
            return (
              <button type="button" key={typeof source === "string" ? source : `source:${source.name}`}
                ref={source === "favorites" ? favoriteFilter : undefined}
                aria-label={label} title={label} aria-pressed={selected(source)} tabIndex={selected(source) ? 0 : -1}
                onClick={(event) => {
                  // The focused model can disappear on filtering. On a phone keep the keyboard down.
                  if (window.matchMedia?.("(pointer: coarse)").matches) event.currentTarget.focus({ preventScroll: true });
                  else input.current?.focus({ preventScroll: true });
                  setFilter(source);
                }}>
                {source === "all" ? <Layers aria-hidden="true" /> : source === "favorites" ? <Star aria-hidden="true" />
                  : source.mark ? <span className="inline-flex" aria-hidden="true"><AgentMark agent={source.mark} size={18} /></span>
                  : <span className="picker-initial" aria-hidden="true">{fallbackInitial(source.name)}</span>}
              </button>
            );
          })}
        </div>
      )}
      <div className="composer-model-models" onWheel={byHand} onTouchMove={byHand} onKeyDown={byHand}>
        <div className={cn("picker-heading composer-model-search", MENU_SEARCH_FOCUS_CLS)}>
          <Search aria-hidden="true" />
          <input ref={input} type="search" className="input" value={query} aria-label={t("Search models")} aria-controls={id}
            placeholder={filter === "all" ? t("Search models…") : sourceName} autoComplete="off" spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || isImeComposingKey(event)) return;
              event.preventDefault();
              if (searching && matches[0]) onPick(matches[0].id);
            }} />
          {query ? <button type="button" className="picker-clear" aria-label={t("Clear model search")}
            onClick={() => { setQuery(""); input.current?.focus(); }}><X aria-hidden="true" /></button>
            : <span className="picker-count" aria-hidden="true">{matches.length}</span>}
        </div>
        <div ref={list} className="composer-model-rows">
          <div id={id} className="picker-list" role="radiogroup" aria-label={t("Model")}>
            {showDefault && <button type="button" className="picker-row" role="radio" aria-checked={!current}
              tabIndex={firstStop ? 0 : -1} data-model-default="" onClick={() => onPick("")}>
              <RotateCcw aria-hidden="true" /><span>{t("Agent default")}</span>{!current && <Check aria-hidden="true" />}
            </button>}
            {visible.map((choice, index) => {
              const checked = current === choice.id;
              const mark = modelMakerMark(choice.id) ?? agent;
              const favorite = favorites.has(choice.id);
              const name = modelOptionText(choice);
              return (
                <div className="picker-model-line" key={choice.id}>
                  <button type="button" className="picker-row" role="radio" aria-checked={checked} aria-label={name} data-model-id={choice.id}
                    aria-keyshortcuts="Shift+Enter" title={choice.name === choice.id ? choice.id : `${choice.name} · ${choice.id}`}
                    tabIndex={!firstStop && index === Math.max(0, active) ? 0 : -1}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && event.shiftKey && !isImeComposingKey(event)) {
                        event.preventDefault();
                        toggle(choice.id);
                      }
                    }}
                    onClick={() => onPick(choice.id)}>
                    {mark && <span className="composer-model-mark" aria-hidden="true"><AgentMark agent={mark} size={16} /></span>}
                    <span className="picker-label">
                      <span className={cn("menu-item-main", choice.name === choice.id && "is-id")}>{choice.name}</span>
                      {choice.detail && <span className="composer-model-detail">{choice.detail}</span>}
                    </span>
                    {checked && <Check className="composer-model-check" aria-hidden="true" />}
                  </button>
                  <button type="button" className="picker-star" aria-pressed={favorite}
                    aria-label={favorite ? t("Remove {model} from favorites", { model: name }) : t("Add {model} to favorites", { model: name })}
                    title={favorite ? t("Remove from favorites") : t("Add to favorites")} tabIndex={-1}
                    onClick={() => toggle(choice.id)}>
                    <Star aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
          {!matches.length && !showDefault && <p className="composer-model-none" role="status">
            {filter === "favorites" && !searching ? t("Star a model to find it here.") : t("No matches")}
          </p>}
          {folded && <button type="button" tabIndex={-1} className="picker-row composer-model-more" onClick={(event) => {
            if (document.activeElement === event.currentTarget) {
              revealed.current = true;
              list.current?.querySelectorAll<HTMLElement>("[data-model-id]")[SHOWN - 1]?.focus({ preventScroll: true });
            }
            setExpanded(true);
          }}>
            <ChevronDown aria-hidden="true" /><span>{t("Show more")}</span><span>+{matches.length - SHOWN}</span>
          </button>}
        </div>
        {onCustom && <button type="button" className="picker-custom" onClick={onCustom}>
          <Pencil aria-hidden="true" />{t("Other model…")}
        </button>}
      </div>
    </div>
  );
}

// A provider can list the selected level first, regardless of its intensity.
const BARS = new Map([
  ["minimal", 1], ["extra-low", 1], ["low", 1], ["medium", 2], ["high", 3],
  ["xhigh", 4], ["max", 4], ["ultra", 4],
]);

export function EffortGlyph({ level }: { level: string | null }) {
  const bars = BARS.get(level ?? "") ?? 0;
  return <span className="picker-effort-glyph" aria-hidden="true">{[1, 2, 3, 4].map((step) =>
    <span key={step} data-filled={step <= bars || undefined} />)}</span>;
}

export function EffortChoices({ efforts, current, modelName, allowDefault, onPick }: ChoicesProps & {
  efforts: readonly PaneModelEffort[]; modelName: string | null; allowDefault: boolean;
}) {
  const id = useId();
  const t = useT();
  const options: readonly PaneModelEffort[] = allowDefault ? [{ id: "", label: t("Default") }, ...efforts] : efforts;
  const home = Math.max(0, options.findIndex(({ id }) => id === current));
  return (
    <div className="composer-model-efforts">
      <div className="picker-heading">
        <span id={id} className="composer-model-head">{t("Reasoning")}</span>
        {modelName && <span className="picker-current" title={modelName}>{modelName}</span>}
      </div>
      <div className="composer-model-levels" role="radiogroup" aria-labelledby={id}>
        {options.map((choice, index) => {
          const checked = choice.id === current;
          const name = choice.label || choice.id;
          return (
            <button key={choice.id} type="button" role="radio" data-effort-id={choice.id} aria-checked={checked} tabIndex={index === home ? 0 : -1}
              className={cn("picker-row", choice.default && "is-default")} title={choice.default ? `${name} · ${t("Default")}` : choice.id || name}
              onClick={() => onPick(choice.id)}>
              <EffortGlyph level={choice.id} />
              <span className="menu-item-main" translate={choice.id ? "no" : undefined}>{name}</span>
              {choice.default && <span className={cn("composer-model-default", checked && "visually-hidden")}>{t("Default")}</span>}
              {checked && <Check aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
