/** The choice of a model and of how hard it thinks. Its layout is the old client's, which has it from T3 Code (MIT, see THIRD_PARTY_NOTICES.md). */
import { Popover } from "@base-ui/react/popover";
import { Check, ChevronDown, Layers, RotateCw, Search, Star, TriangleAlert, X } from "lucide-react";
import { type KeyboardEvent, type RefObject, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { effortsNow, listedAs } from "../../../packages/wire/models.ts";
import { Models, type Pane } from "../../../packages/wire/v1.ts";
import { handy, useBack } from "./back.ts";
import { composes } from "./keys.ts";
import { makerOf, type ModelControl, type Part, type Pick } from "./model.tsx";
import { within } from "./outbox.ts";
import { Mark, useNarrow } from "./parts.tsx";
import { oldName, recall, remember } from "./remember.ts";
import { Sheet } from "./sheet.tsx";
import { use, usedIn, useWhose } from "./used.ts";
import { fetch, ownAddress, PAGE, pcIn } from "./way.ts";
import { t } from "./chat/words.ts";

/** So many models are shown at first. */
const SHOWN = 6;
/** What a program offers hardly changes; it is asked again after so long. */
const FRESH_MS = 10 * 60_000, PATIENCE_MS = 40_000;
const lists = new Map<string, { at: number; models: Models }>();

const ROW = "flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-base/tight text-text outline-offset-[-2px] aria-checked:bg-row aria-checked:text-strong min-h-8 touch:min-h-11 hover:bg-hover";
const HEAD = "mx-3 flex h-11.5 flex-none items-center gap-2 border-b border-hair-strong text-dim";
const LIST = "min-h-0 overflow-y-auto overscroll-contain p-2 [scrollbar-width:thin]";

type Listed = Models["models"][number];
type Agent = NonNullable<Pane["agent"]>;
interface Row extends Listed { /** Where the name alone does not tell it from another one. */ detail: string | null; source: string | null; words: string }

const MAKERS = { claude: "Anthropic", codex: "OpenAI", agy: "Google" } as const, ROUTES: Readonly<Record<string, string>> = { anthropic: "Anthropic", openai: "OpenAI", google: "Google" };
const MARKED = new Map<string, string>(Object.entries(MAKERS).map(([mark, name]) => [name, mark]));
/** Whom a model is had from: the route before the `/`, else its maker. */
function sourceOf(id: string): string | null {
  const slash = id.indexOf("/"), route = id.slice(0, Math.max(0, slash)), maker = makerOf(id);
  return route ? ROUTES[route] ?? route : maker && MAKERS[maker];
}

function rowsOf(models: readonly Listed[]): Row[] {
  const often = (names: readonly string[], name: string): boolean => names.filter((other) => other === name).length > 1;
  const names = models.map(({ name }) => name), short = names.map((name) => name.replace(/^Claude (?=\S)/, ""));
  return models.map((model, i) => {
    const name = often(short, short[i]!) ? model.name : short[i]!, source = sourceOf(model.id);
    return { ...model, name, detail: name !== model.id && often(names, model.name) ? model.id : null, source, words: [model.name, model.id, source].join("\n").toLowerCase() };
  });
}

/** Those with every word of `text`; the one that is called so comes first. */
function found(rows: readonly Row[], text: string): Row[] {
  const words = text.trim().toLowerCase().split(/\s+/), hits = rows.filter((row) => words.every((word) => row.words.includes(word)));
  return [...hits.filter(({ id }) => id.toLowerCase() === words[0]), ...hits.filter(({ id }) => id.toLowerCase() !== words[0])];
}

interface PickerProps { control: ModelControl; agent: Agent | null; part: Part; button: RefObject<HTMLButtonElement | null> }

export function Picker({ control, agent, part, button }: PickerProps) {
  const { at, runs, program, trouble, look, change } = control, narrow = useNarrow(), body = useRef<HTMLDivElement>(null), whose = useWhose();
  const list = `${at}|${program}`;
  const [read, setRead] = useState<Models | null | "failed">(() => { const kept = lists.get(list); return kept && Date.now() - kept.at < FRESH_MS ? kept.models : null; });
  useEffect(() => {
    if (read !== null) return;
    const over = new AbortController();
    void fetch(`${at}?${new URLSearchParams({ program: program! })}`, { signal: within(PATIENCE_MS) }).then(async (answer) => Models.parse(answer.ok ? await answer.json() : null)).catch(() => "failed" as const).then((now) => {
      if (over.signal.aborted) return;
      if (now !== "failed") lists.set(list, { at: Date.now(), models: now });
      setRead(now);
    });
    return () => over.abort();
  }, [at, program, list, read]);
  const models = read && read !== "failed" ? read.models : [], runsNow = listedAs(models, runs), efforts = effortsNow(models, runs);

  const first = (): HTMLElement | null => body.current?.querySelector<HTMLElement>(part === "effort" ? "[data-part=effort] [tabindex='0']" : narrow || matchMedia("(pointer: coarse)").matches ? "[data-part=model] [role=radio][tabindex='0']" : "input") ?? body.current;
  // the list may come before the panel has the focus, or after it
  const settle = (): void => { if (document.activeElement === body.current) first()?.focus({ preventScroll: true }); };
  useLayoutEffect(settle, [read]);
  const close = (): void => { look(null); button.current?.focus({ preventScroll: true }); };
  const pick = (to: Pick): void => {
    close();
    if ("model" in to ? to.model !== runsNow?.id : to.effort !== runs.effort) void change(to);
  };

  useBack(close, !narrow && handy());
  const inside = (
    <div ref={body} data-panel tabIndex={-1} className="flex min-h-0 flex-col outline-none" onFocus={settle} onKeyDown={(event) => step(event, body.current!, narrow)}>
      {trouble && <p className="flex gap-2 px-3 py-2.5 text-blocked" role="alert"><TriangleAlert size={16} className="mt-0.5 flex-none" />{trouble}</p>}
      {read === null && <p className="px-3 py-2.5 text-dim" role="status">{t.readingModels}</p>}
      {read === "failed" && <><p className="flex gap-2 px-3 py-2.5 text-blocked" role="alert"><TriangleAlert size={16} className="mt-0.5 flex-none" />{t.modelsUnread}</p>
        <button type="button" {...use("trouble_again")} className={`${ROW} mx-2 mb-2 w-auto`} onClick={() => setRead(null)}><RotateCw size={16} className="text-dim" />{t.tryAgain}</button></>}
      {models.length > 0 && <div className={`flex min-h-0 ${narrow ? `flex-col overflow-y-auto overscroll-contain ${models.length > 7 ? "h-[min(80dvh,30rem)]" : ""}` : models.length > 7 ? "h-86.5" : "max-h-86.5"}`}>
        <Choices models={models} current={runsNow?.id} agent={agent} machine={pcIn(at) === ownAddress() ? "local" : oldName(at)} pick={(model) => pick({ model })} />
        {efforts.length > 0 && <Levels efforts={efforts} usual={runsNow?.usual ?? null} current={runs.effort} name={runs.model?.name ?? agent?.name} pick={(effort) => pick({ effort })} />}
      </div>}
      {read && read !== "failed" && read.keeps && <p className="border-t border-hair px-3 py-2.5 text-xs/normal text-dim">{t.keepsModel(agent?.name ?? "")}</p>}
    </div>
  );
  if (narrow) return <Sheet label={t.modelAndEffort} open onClose={close} focus={first}>{inside}</Sheet>;
  return (
    <Popover.Root open onOpenChange={(open, { reason, event, cancel }) => {
      if (open) return;
      // its button closes it itself, and a word that is being composed ends first
      if (reason === "outside-press" && button.current?.contains(event.target as Node)) return cancel();
      if (reason === "escape-key" && (event as globalThis.KeyboardEvent).isComposing) return cancel();
      if (reason === "escape-key") close(); else look(null);
    }}>
      <Popover.Portal {...whose}>
        <Popover.Positioner anchor={button} side="top" align="end" sideOffset={4} collisionPadding={8} className="z-10">
          <Popover.Popup initialFocus={first} finalFocus={false} aria-label={t.modelAndEffort} className={`flex max-h-(--available-height) max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-lg border border-hair-strong bg-pop text-base text-text shadow-menu outline-none ${efforts.length > 0 ? "w-138" : "w-90"}`}>{inside}</Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Arrows only move about; Enter or the space bar is what chooses. */
function step(event: KeyboardEvent, panel: HTMLElement, narrow: boolean): void {
  if (composes(event.nativeEvent) || event.altKey || event.ctrlKey || event.metaKey) return;
  const from = event.target as HTMLElement, group = from.closest<HTMLElement>("[data-part]"), of = (part: string): HTMLElement | null => panel.querySelector(`[data-part=${part}] [tabindex='0']`);
  const field = panel.querySelector<HTMLInputElement>("input"), part = group?.dataset["part"], go = (to: HTMLElement | null | undefined): void => { if (to) { event.preventDefault(); to.focus(); } };
  if (event.key === "Tab") {
    // only the sheet keeps the focus in itself
    const stops = [of("source"), field, of("model"), of("effort")].filter((stop) => stop !== null), here = stops.indexOf(from === field ? field : group?.querySelector<HTMLElement>("[tabindex='0']") ?? from);
    return go(stops[here + (event.shiftKey ? -1 : 1)] ?? (narrow ? stops.at(event.shiftKey ? -1 : 0) : null));
  }
  if (event.shiftKey || (!group && from !== field)) return;
  const { key } = event, left = key === "ArrowLeft", right = key === "ArrowRight", written = from === field && field?.value;
  if (right && part === "source") return go(field);
  if (left && part === "effort" && !narrow) return go(field);
  if ((left || right) && part !== "source" && part !== "effort") { if (!written) go(of(left ? "source" : "effort")); return; }
  const rows = [...(group ?? panel.querySelector("[data-part=model]"))?.querySelectorAll<HTMLElement>("[data-stop]") ?? []], at = rows.indexOf(from);
  const down = key === "ArrowDown" || (right && part === "effort"), up = key === "ArrowUp" || (left && part === "effort");
  if (from === field) { if (down) go(rows[0]); return; }
  if (key === "Home") return go(rows[0]);
  if (key === "End") return go(rows.at(-1));
  if (up && at === 0 && part === "model") return go(field);
  if (down || up) go(rows[(at + (down ? 1 : -1) + rows.length) % rows.length]);
}

function Choices({ models, current, agent, machine, pick }: { models: readonly Listed[]; current: string | undefined; agent: Agent | null; machine: string; pick: (model: string) => void }) {
  // the old client's name for them, so that both have the same
  const key = `ovis:model-favorites:v1:${JSON.stringify([PAGE, machine, agent?.id ?? null])}`;
  const [stars, setStars] = useState(() => starred(key)), rows = useMemo(() => rowsOf(models), [models]), id = useId();
  const [from, setFrom] = useState(() => current !== undefined && stars.includes(current) ? "stars" : "all"), [text, setText] = useState(""), [all, setAll] = useState(false);
  const list = useRef<HTMLDivElement>(null), field = useRef<HTMLInputElement>(null), searches = text.trim() !== "";
  const matches = searches ? found(rows, text) : rows.filter((row) => from === "all" || (from === "stars" ? stars.includes(row.id) : row.source === from.slice(1)));
  const at = matches.findIndex((row) => row.id === current), folded = !all && !searches && from === "all" && matches.length > SHOWN + 1 && at < SHOWN;
  const sources = [...new Set(rows.flatMap(({ source }) => source ?? []))];

  useLayoutEffect(() => {
    const box = list.current!, row = box.querySelector<HTMLElement>("[aria-checked=true]");
    box.scrollTop = row && !searches ? row.offsetTop - box.offsetTop - (box.clientHeight - row.offsetHeight) / 2 : 0;
  }, [from, text]);
  const star = (model: string): void => {
    const now = stars.includes(model) ? stars.filter((other) => other !== model) : [...stars, model];
    setStars(now);
    remember(key, JSON.stringify(now));
    // its row goes away with the focus in it
    const row = from === "stars" && !searches && !now.includes(model) ? document.activeElement?.closest("[data-part=model]") : null;
    if (row) row.closest("[data-panel]")?.querySelector<HTMLElement>("[data-part=source] [tabindex='0']")?.focus();
  };
  const showAll = (byKey: boolean): void => { setAll(true); if (byKey) requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>("[data-stop]")[SHOWN]?.focus()); };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 max-wide:min-h-60">
      {!searches && rows.length > 1 && <div data-part="source" role="toolbar" aria-orientation="vertical" aria-label={t.filterModels} className="flex w-12 flex-none flex-col items-center gap-1 overflow-y-auto border-r border-hair bg-well px-1 py-2 [scrollbar-width:none]">
        {["all", "stars", ...sources.length > 1 ? sources.map((source) => `=${source}`) : []].map((source) => {
          const label = source === "all" ? t.allModels : source === "stars" ? t.favorites : source.slice(1), mark = MARKED.get(label), on = source === from;
          return <button key={source} type="button" {...use("model_source")} data-stop aria-label={label} title={label} aria-pressed={on} tabIndex={on ? 0 : -1} onClick={(event) => { setFrom(source); (matchMedia("(pointer: coarse)").matches ? event.currentTarget : field.current!).focus({ preventScroll: true }); }}
            className="group relative grid min-h-8 w-full flex-none place-items-center rounded-md text-dim outline-offset-[-2px] hover:bg-hover aria-pressed:bg-hover aria-pressed:text-strong touch:min-h-11">
            {source === "all" ? <Layers size={18} /> : source === "stars" ? <Star size={18} className="group-aria-pressed:fill-current group-aria-pressed:text-accent" /> : mark ? <Mark agent={{ id: mark, name: label }} /> : <b className="font-semibold" aria-hidden>{label.slice(0, 1).toUpperCase()}</b>}
            {on && <i className="absolute right-0 h-4 w-0.5 rounded-full bg-accent" />}
          </button>;
        })}
      </div>}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className={`${HEAD} focus-within:border-accent`}>
          <Search size={16} className="flex-none" />
          <input ref={field} type="search" {...use("model_search")} value={text} aria-label={t.searchModels} aria-controls={id} placeholder={from === "all" ? t.searchModels : from === "stars" ? t.favorites : from.slice(1)} autoComplete="off" spellCheck={false}
            className="h-full min-w-0 flex-1 bg-transparent text-strong outline-none [&::-webkit-search-cancel-button]:hidden touch:text-[16px]"
            onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !composes(event.nativeEvent) && searches && matches[0]) { usedIn(event.currentTarget, "model_pick"); pick(matches[0].id); } }} />
          {text ? <button type="button" className="grid size-8 flex-none place-items-center rounded-sm hover:bg-hover touch:size-11" aria-label={t.clearSearch} onClick={() => { setText(""); field.current!.focus(); }}><X size={16} /></button> : <span className="text-xs tabular-nums" aria-hidden>{matches.length}</span>}
        </div>
        <div ref={list} data-part="model" className={LIST}>
          <div id={id} role="radiogroup" aria-label={t.model} className="flex flex-col gap-0.5">{(folded ? matches.slice(0, SHOWN) : matches).map((row, i) => {
            const on = row.id === current, name = row.detail ? `${row.name} · ${row.detail}` : row.name, liked = stars.includes(row.id);
            return <div key={row.id} className="group flex items-stretch rounded-md hover:bg-hover has-aria-checked:bg-row">
              <button type="button" {...use("model_pick")} role="radio" data-stop aria-checked={on} aria-label={name} title={row.name === row.id ? row.id : `${row.name} · ${row.id}`} tabIndex={i === Math.max(0, at) ? 0 : -1} className={`${ROW} flex-1 hover:bg-transparent aria-checked:bg-transparent`}
                onClick={() => pick(row.id)} onKeyDown={(event) => { if (event.key === "Enter" && event.shiftKey) { event.preventDefault(); usedIn(event.currentTarget, "model_star"); star(row.id); } }}>
                <Mark agent={{ id: makerOf(row.id) ?? agent?.id ?? "", name: row.source ?? agent?.name ?? "?" }} size={16} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5 break-words"><span className={row.name === row.id ? "font-mono text-sm" : ""}>{row.name}</span>{row.detail && <span className="font-mono text-xs text-dim">{row.detail}</span>}</span>
                {on && <Check size={14} className="flex-none" />}
              </button>
              <button type="button" {...use("model_star")} tabIndex={-1} aria-pressed={liked} aria-label={(liked ? t.unstar : t.star)(name)} title={(liked ? t.unstar : t.star)(name)} onClick={() => star(row.id)}
                className={`grid w-8 flex-none place-items-center rounded-md hover:bg-hover touch:w-11 ${liked ? "text-accent" : "text-dim opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 touch:opacity-100"}`}><Star size={14} fill={liked ? "currentColor" : "none"} /></button>
            </div>;
          })}</div>
          {matches.length === 0 && <p className="my-4 text-center text-sm text-dim" role="status">{from === "stars" && !searches ? t.noFavorites : t.nothingFound}</p>}
          {folded && <button type="button" {...use("model_more")} data-stop tabIndex={-1} className={`${ROW} mt-0.5 w-full text-sm text-dim`} onClick={(event) => showAll(event.detail === 0)}><ChevronDown size={16} />{t.showMore} +{matches.length - SHOWN}</button>}
        </div>
      </div>
    </div>
  );
}

/** From the weakest to the strongest, as the program lists them; on a phone side by side. */
function Levels({ efforts, usual, current, name, pick }: { efforts: readonly string[]; usual: string | null; current: string | null | undefined; name: string | undefined; pick: (effort: string) => void }) {
  const id = useId(), home = Math.max(0, efforts.indexOf(current ?? ""));
  return (
    <div data-part="effort" className="flex min-h-0 flex-none flex-col max-wide:border-t max-wide:border-hair wide:w-48 wide:border-l wide:border-hair wide:bg-well">
      <div className={`${HEAD} max-wide:h-8.5 max-wide:border-0 max-wide:text-xs`}><span id={id}>{t.reasoning}</span><span className="min-w-0 flex-1 truncate text-right text-xs" title={name}>{name}</span></div>
      <div role="radiogroup" aria-labelledby={id} className={`${LIST} flex flex-col gap-0.5 max-wide:flex-row max-wide:flex-wrap max-wide:gap-1 max-wide:px-3 max-wide:pt-0`}>{efforts.map((effort, i) => {
        const on = effort === current;
        return <button key={effort} type="button" {...use("model_effort")} role="radio" data-stop aria-checked={on} tabIndex={i === home ? 0 : -1} title={effort === usual ? `${effort} · ${t.usual}` : effort} onClick={() => pick(effort)}
          className={`${ROW} wide:flex-none max-wide:min-w-11 max-wide:flex-[1_0_22%] max-wide:justify-center max-wide:border max-wide:border-hair max-wide:bg-input max-wide:text-sm max-wide:aria-checked:border-hair-strong max-wide:aria-checked:font-semibold ${efforts.length === 5 || efforts.length === 6 ? "max-wide:basis-[30%]" : ""}`}>
          <span className="wide:flex-1">{effort}</span>
          {effort === usual && !on && <span className="text-xs text-dim max-wide:hidden">{t.usual}</span>}{on && <Check size={14} className="flex-none max-wide:hidden" />}
        </button>;
      })}</div>
    </div>
  );
}

function starred(key: string): string[] {
  try { const ids: unknown = JSON.parse(recall(key) ?? "[]"); return Array.isArray(ids) ? ids.filter((id) => typeof id === "string" && id !== "") : []; } catch { return []; }
}
