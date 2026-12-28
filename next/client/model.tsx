import { ChevronDown, LoaderCircle, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Pane, Runs } from "../protocol/v1.ts";
import type { ChatReader } from "./chat/reader.ts";
import { later } from "./later.ts";
import { act, stopOf, uuid } from "./outbox.ts";
import { Mark } from "./parts.tsx";
import { settingsVersion } from "./settings.ts";
import { shows } from "./used.ts";
import { t } from "./chat/words.ts";

const usePicker = later(() => import("./picker.tsx")), useRing = later(() => import("./ring.tsx"));

/** What of the two is chosen. */
export type Part = "model" | "effort";
export type Pick = { model: string } | { effort: string };

/** What a pane's program runs, and the one way it is changed from here. */
export interface ModelControl {
  at: string;
  runs: Runs;
  /** The program whose model its PC can change; null where it cannot. */
  program: string | null;
  /** What is being changed now. Its program may ask about it, which its PC answers. */
  changing: Part | null;
  /** Whether a question that waits now came up with the change. */
  asks: (question: string) => boolean;
  /** Why the last change came to nothing, until somebody looks again. */
  trouble: string | null;
  /** The chat was read, which tells what runs, or cannot be. */
  known: boolean;
  /** Which part somebody looks at. */
  open: Part | null;
  look: (part: Part | null) => void;
  change: (to: Pick) => Promise<void>;
}

const NOTHING: Runs = {};
/** What its program asks about a change its PC answers at once. A question that stays longer is for a person. */
const STAYS_MS = 2_000;

export function useModel(address: string, pane: Pane, reader: ChatReader, waits: string | undefined): ModelControl {
  const view = useSyncExternalStore(reader.subscribe, reader.view), known = useSyncExternalStore(reader.subscribe, () => reader.view() !== null || reader.failed()), at = `${address}/v1/panes/${encodeURIComponent(pane.id)}/model`;
  const [now, setNow] = useState<{ of: string; part: Part; waited: string | undefined; told?: true } | null>(null), [failed, setFailed] = useState<{ of: string; why: string } | null>(null), [open, setOpen] = useState<Part | null>(null);
  /** The conversation it was opened over, from the first look until the next one from the box: what is picked is meant for that, and it closes before it is sent. */
  const over = useRef<{ conversation: string | undefined; open: boolean } | null>(null);
  const look = useCallback((part: Part | null) => {
    setOpen(part);
    if (!part) { setFailed(null); if (over.current) over.current.open = false; }
    else if (!over.current?.open) over.current = { conversation: reader.end().conversation ?? undefined, open: true };
  }, [reader]);
  const program = view?.program ?? null, asked = useRef(waits);
  useEffect(() => { asked.current = waits; });
  const latest = useRef(0);
  const change = useCallback(async (to: Pick) => {
    if (!program) return;
    const mine = ++latest.current;
    setFailed(null);
    const conversation = over.current ? over.current.conversation : reader.end().conversation ?? undefined;
    setNow({ of: program, part: "model" in to ? "model" : "effort", waited: asked.current });
    const receipt = await act(at, { request: uuid(), program, conversation, stop: await stopOf(`${address}|${pane.id}`), ...to }).catch(() => ({ result: "unclear" as const }));
    setNow((now) => now?.of === program ? { ...now, told: true } : now);
    // what it runs now is told with the chat
    if (receipt?.result === "delivered") await reader.read();
    else if (mine === latest.current) setFailed({ of: program, why: !receipt ? t.connection.lost : receipt.result === "refused" ? t.notChanged[receipt.why === "not_installed" || receipt.why === "signed_out" || receipt.why === "linked" || receipt.why === "command" ? "failed" : receipt.why] : t.changeUnclear });
    setNow((now) => now?.of === program ? null : now);
  }, [at, program, reader]);
  // what was changed in the program before says nothing about this one
  const came = now?.of === program && !now.told && waits !== now.waited ? waits : undefined, [stays, setStays] = useState<string>();
  useEffect(() => {
    if (came === undefined) return;
    const timer = setTimeout(() => setStays(came), STAYS_MS);
    return () => clearTimeout(timer);
  }, [came]);
  return { at, runs: view?.runs ?? NOTHING, program, changing: now?.of === program ? now.part : null, asks: (question) => question === came && question !== stays, trouble: failed?.of === program ? failed.why : null, known, open, look, change };
}

/** The maker of a model, where its name tells one that has a mark. */
export function makerOf(id: string): "claude" | "codex" | "agy" | null {
  const name = id.slice(id.lastIndexOf("/") + 1);
  return name.startsWith("claude-") ? "claude" : /^(?:gpt-|codex-|o\d+(?:-|$))/.test(name) ? "codex" : /^gemini(?:-|\s|$)/i.test(name) ? "agy" : null;
}

/** Its ground is that of what goes on in the background (chat/going.tsx). It gives way before all others in the row do. */
const PILL = "flex h-8.5 shrink-[99999999] items-center gap-2 rounded-full bg-pill px-3 text-xs text-dim @max-[24rem]:gap-1.5 @max-[24rem]:px-2.5";
/** Its words go first, and its sign never. */
const WORDS = "flex h-full items-center gap-2 @max-[24rem]:gap-1.5";
/** What the pane runs, in the message box, and how it stands with its program; where the model can be changed from here a press opens the choice. */
export function ModelPill({ control, pane }: { control: ModelControl; pane: Pane }) {
  const { runs: { model, effort, plans, context }, program, changing, trouble, open, look } = control, picker = usePicker(), button = useRef<HTMLButtonElement>(null);
  const [slow, setSlow] = useState(false);
  // a quick change does not flicker
  useEffect(() => {
    if (!changing) return setSlow(false);
    const timer = setTimeout(() => setSlow(true), 1_000);
    return () => clearTimeout(timer);
  }, [changing]);
  // no more ground than words: what a wrapped line leaves free behind its last word is not the pill's
  const words = useRef<HTMLSpanElement>(null), fitted = useRef<{ to: readonly unknown[]; end: () => void }>(undefined);
  useLayoutEffect(() => {
    const line = words.current, pill = line?.parentElement!.parentElement, before = pill?.previousElementSibling;
    // to measure it lays the page out: only for other words, for letters that may be of another size or font by now, or beside another one
    const to = [line, pill, before, pill?.className, pill?.childElementCount, line?.parentElement!.childElementCount, line && JSON.stringify([...line.children].map((one) => [one.getAttribute("class"), one.textContent])), settingsVersion(), document.fonts.size];
    if (fitted.current?.to.every((one, at) => one === to[at])) return;
    fitted.current?.end();
    fitted.current = undefined;
    if (!line || !pill) return;
    const fit = (): void => {
      line.style.maxWidth = "";
      const { left, top } = line.getBoundingClientRect();
      line.style.maxWidth = `${Math.ceil(Math.max(0, ...[...line.children].map((one) => one.getBoundingClientRect()).filter((one) => one.top < top + 10).map(({ right }) => right - left)))}px`;
    };
    fit();
    // its own size changes as others come, and the free room before it as they go
    const observer = new ResizeObserver(fit);
    for (const one of [pill, before, pill.parentElement]) if (one) observer.observe(one);
    // a font that comes late makes the words wider
    document.fonts.addEventListener("loadingdone", fit);
    fitted.current = { to, end: () => { observer.disconnect(); document.fonts.removeEventListener("loadingdone", fit); } };
  });
  useLayoutEffect(() => () => { fitted.current?.end(); fitted.current = undefined; }, []);
  const ring = useRing(plans === true || !!context), stands = ring && (plans || context) && <ring.Standing plans={plans} context={context} />;
  if (!model && !effort && !program) return stands ? <span className={PILL}>{stands}</span> : null;
  const pill = `${PILL} ${stands ? plans ? "min-w-20 @max-[16rem]:min-w-15" : "min-w-15" : "min-w-9.5"}`;
  const says = changing ? t.changing[changing] : trouble, sign = changing && slow ? <LoaderCircle size={12} className="flex-none animate-spin" /> : trouble && <TriangleAlert size={12} className="flex-none text-blocked" />;
  // what stands behind the name goes to a second line, which is not seen, before that loses a letter; and so does the name once there is no room for some of them
  const inside = <><Mark agent={model && makerOf(model.id) === "agy" ? { id: "agy", name: "" } : pane.agent} size={14} />
    <span ref={words} className="flex h-5 min-w-0 flex-wrap gap-x-2 overflow-hidden text-left leading-5">
      <i className="-mr-2 h-5" />
      <span className={`max-w-full min-w-8 truncate text-text group-hover:text-strong ${!model ? "" : model.name === model.id ? "font-mono" : "font-medium"}`} title={model?.id}>{model?.name ?? t.chooseModel}</span>
      {/* behind a name alone, "off" would be said of the model */}
      {effort && <span title={t.effort(effort)}>{/^(?:off|none)$/.test(effort) && "· "}{effort}</span>}
      {program && !sign && <ChevronDown size={12} className="h-full flex-none" />}
    </span>{sign}</>;
  if (!program) return <span className={pill}><span className={`min-w-3.5 ${WORDS}`} role="group" aria-label={t.modelAndEffort}>{inside}</span>{stands}</span>;
  return <span className={pill}>
    <button ref={button} type="button" {...shows("model_picker")} className={`group relative -ml-3 min-w-6.5 rounded-full pl-3 @max-[24rem]:-ml-2.5 @max-[24rem]:pl-2.5 ${stands ? "" : "-mr-3 pr-3 @max-[24rem]:-mr-2.5 @max-[24rem]:pr-2.5"} ${WORDS} touch:after:absolute touch:after:inset-x-0 touch:after:-inset-y-1.25 aria-disabled:cursor-progress`} aria-haspopup="dialog" aria-expanded={open !== null} aria-disabled={changing !== null} title={says ?? t.changeModel} onClick={() => { if (!changing) look(open ? null : "model"); }}>
      {inside}
      <span className="sr-only" role="status">{changing && says}</span>
    </button>
    {stands}
    {open && !changing && picker && <picker.Picker key={program} control={control} agent={pane.agent} part={open} button={button} />}
  </span>;
}
