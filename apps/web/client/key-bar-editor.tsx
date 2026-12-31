import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Keyboard, type LucideIcon, Plus, RotateCcw, Trash2, Undo2, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, type Ref, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { type CarriedKey, carryKey, DEFAULT_KEY_BAR_LAYOUT, editKeyBar, KEY_BAR_CUSTOM_STYLES, KEY_BAR_ITEMS_MAX, KEY_BAR_OWN_MAX, KEY_PALETTE_BASIC, KEY_PALETTE_FUNCTION, type KeyBarCustomStyle, type KeyBarEdit, keyBarEditRefusal, type KeyBarEditState, type KeyBarItem, keyBarItemId, keyBarItemLabel, keyBarLayoutOf, type KeyBarSnapshot, type KeyBarUndoStep, ownKeys, putCarriedKeyDown, pushUndo, sameKeyBarState, trackCarriedKey, watchKeyDrag } from "../../../packages/terminal/index.ts";
import { NewKey } from "./key-bar-new.tsx";
import { KEY_ICONS } from "./settings-parts.tsx";
import { settingsVersion, subscribeSettings } from "./settings.ts";
import { KeysRow } from "./terminal/keys-row.tsx";
import { barLook, barNow, barStyle, colorsNow, keepBar, keepBarStyle, keyLook, terminalSettings } from "./terminal/settings.ts";
import { use } from "./used.ts";
import type { SettingsWords } from "./words/settings/en.ts";

const ARROWS: Readonly<Record<string, LucideIcon>> = { ArrowUp: ChevronUp, ArrowDown: ChevronDown, ArrowLeft: ChevronLeft, ArrowRight: ChevronRight };
const KEY = "relative inline-flex min-w-11 flex-none cursor-pointer touch-manipulation items-center justify-center whitespace-nowrap font-mono text-sm select-none [-webkit-touch-callout:none]";
const CHIP = `${KEY} h-9 gap-1 rounded-sm border bg-panel px-2 shadow-edge before:absolute before:-inset-y-1 before:inset-x-0`, ON = "aria-pressed:border-transparent aria-pressed:bg-accent-soft aria-pressed:text-strong";
/** The key that is carried, as it follows the pointer over everything else. */
const CARRIED = "pointer-events-none fixed top-0 left-0 z-60 inline-flex items-center justify-center gap-1 border border-accent bg-raised px-2 font-mono text-sm whitespace-nowrap text-strong shadow-menu scale-108";
/** A line of a wheel that counts lines. */
const LINE_PX = 40;

/** A key as it is said: a panel by what it opens, a button by what it does. */
function nameOf(item: KeyBarItem, names: Readonly<Record<string, string>>): string {
  if (item.type === "panel") return names[item.panel]!;
  if (item.type === "control") return names[item.control]!;
  return item.type === "key" && !item.modifiers && item.label === undefined ? names[item.key] ?? keyBarItemLabel(item) : keyBarItemLabel(item);
}
function Face({ item, name }: { item: KeyBarItem; /** To be read beside the sign. */ name?: string }) {
  const Icon = item.type === "panel" ? KEY_ICONS[item.panel] : item.type === "control" ? KEY_ICONS[item.control] : item.type === "key" && !item.modifiers && item.label === undefined ? ARROWS[item.key] : undefined;
  if (!Icon) return <span className="max-w-36 truncate">{keyBarItemLabel(item)}</span>;
  if (item.type === "control" && item.control === "send" && !name) return <i className="grid size-8 place-items-center rounded-full bg-primary text-on-primary"><Icon size={16} aria-hidden="true" /></i>;
  return <><Icon size={18} aria-hidden="true" />{name && item.type !== "key" && <span className="font-sans">{name}</span>}</>;
}
const Group = ({ title, children }: { title: string; children: ReactNode }) => <section className="flex flex-none flex-col gap-2"><h2 className="text-xs leading-4 font-medium text-dim">{title}</h2><div role="group" aria-label={title} className="flex flex-wrap gap-2">{children}</div></section>;

/**
 * The keys that a bar can have, over the end of a phone with the bar on it: a key is dragged there or tapped, moved and
 * taken off. As in today's Ovis, whose rules it goes by. `children` come behind the keys.
 */
export function KeyBarEditor({ w, children }: { w: SettingsWords; children?: ReactNode }) {
  const version = useSyncExternalStore(subscribeSettings, settingsVersion), k = w.keyBar, bar = barNow(), items = bar.keyBarItems, mine = ownKeys(bar), layout = keyBarLayoutOf(items), { floats } = terminalSettings, colors = colorsNow();
  const [undo, setUndo] = useState<readonly (KeyBarUndoStep & { /** How a bar of one's own looked before it. */ style: KeyBarCustomStyle })[]>([]), [picked, setPicked] = useState<string | null>(null), [drag, setDrag] = useState<{ id: string; onBar: boolean; off: boolean } | null>(null), [making, setMaking] = useState(false);
  /** What the line over the bar says instead of the key that is chosen; of an edit there was no room for, until there is. */
  const [said, setSaid] = useState<{ text: string; edit?: KeyBarEdit } | null>(null);
  const root = useRef<HTMLDivElement>(null), shell = useRef<HTMLDivElement>(null), row = useRef<HTMLDivElement>(null), undoes = useRef<HTMLButtonElement>(null), hint = useId();
  /** Where the keyboard goes, and what the row shows, once it is drawn again. */
  const next = useRef<{ focus?: string; show?: string }>({});

  /** The bar as this editor last knew it: what it opened on, and then what it made of it. */
  const known = useRef<KeyBarSnapshot>(null);
  known.current ??= bar;
  /** How the bar that was set aside looked, where an edit of Lean or Basic took its place: it looks so again once it is back. */
  const aside = useRef<{ bar: string; was: KeyBarCustomStyle }>(null);
  const styleFor = (before: KeyBarEditState, after: KeyBarEditState): KeyBarCustomStyle => {
    const from = keyBarLayoutOf(before.keyBarItems), to = keyBarLayoutOf(after.keyBarItems), style = barStyle(), taken = aside.current;
    // one made out of Lean or Basic looks at first as that did
    if (from !== "custom" && to === "custom") { aside.current = before.keyBarCustomItems !== null && style !== from ? { bar: JSON.stringify(before.keyBarCustomItems), was: style } : null; return from; }
    if (from !== "custom" || to === "custom" || !taken) return style;
    aside.current = null;
    return JSON.stringify(after.keyBarCustomItems) === taken.bar ? taken.was : style;
  };
  const apply = (edit: KeyBarEdit): boolean => {
    // the very bar it is made on, which another tab may have changed since it was drawn
    const before = barNow(), after = editKeyBar(before, edit), refusal = keyBarEditRefusal(before, edit);
    setSaid(refusal && { edit, text: refusal === "my-keys" ? k.fullMine : k.fullBar });
    if (after === before) return false;
    const stale = !sameKeyBarState(before, known.current!), style = barStyle();
    keepBar(after, styleFor(before, after));
    const step = { before, style, after: known.current = barNow() };
    setUndo((steps) => pushUndo(stale ? [] : steps, step));
    return true;
  };
  const place = (item: KeyBarItem, slot: number): boolean => { const done = apply({ type: "place", item, slot }); if (done) next.current.show = keyBarItemId(item); return done; };
  const remove = (id: string): void => {
    const now = barNow().keyBarItems, at = now.findIndex((item) => keyBarItemId(item) === id), beside = now[at + 1] ?? now[at - 1];
    if (apply({ type: "remove", id })) next.current.focus = beside ? keyBarItemId(beside) : "";
  };
  // a change from anywhere else ends what can be undone, also where the bar reads the same again
  useEffect(() => {
    const now = barNow();
    if (sameKeyBarState(now, known.current!)) return;
    known.current = now;
    setUndo([]);
    setSaid((was) => was?.edit && !keyBarEditRefusal(now, was.edit) ? null : was);
  }, [version]);
  const undoLast = (): void => {
    const last = undo.at(-1);
    if (!last) return;
    setSaid(null);
    if (!sameKeyBarState(barNow(), last.after)) return setUndo([]);
    // the look goes back with the layout it was chosen for; one chosen since for the same bar stays
    const back = keyBarLayoutOf(last.before.keyBarItems) !== keyBarLayoutOf(last.after.keyBarItems);
    if (back) aside.current = null;
    keepBar(last.before, back ? last.style : barStyle());
    const now = known.current = barNow(), rest = undo.slice(0, -1), before = rest.at(-1);
    // it is a step further on, and the one before counts from there
    setUndo(before ? [...rest.slice(0, -1), { ...before, after: now }] : rest);
  };

  const keys = (): HTMLElement[] => [...row.current?.children ?? []] as HTMLElement[], keyOf = (id: string | undefined) => keys().find((key) => key.dataset["key"] === id);
  useLayoutEffect(() => {
    const { focus, show } = next.current;
    next.current = {};
    if (show !== undefined) keyOf(show)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (focus !== undefined) (keyOf(focus) ?? undoes.current)?.focus();
  });
  const live = useRef({ apply, place }), carried = useRef<CarriedKey>(null);
  useLayoutEffect(() => { live.current = { apply, place }; });
  useEffect(() => {
    const all = root.current!, order = (): string => barNow().keyBarItems.map(keyBarItemId).join("\n");
    let lifted = "";
    const track = (x: number, y: number, scroll: boolean): number | null => {
      const held = carried.current;
      if (!held || !shell.current || !row.current) return null;
      const was = held.slot, slot = trackCarriedKey(held, shell.current, row.current, keys(), { x, y, scroll });
      if ((slot === null) !== (was === null)) setDrag((now) => now && { ...now, off: slot === null });
      return slot;
    };
    const settle = (): void => {
      if (!carried.current) return;
      delete all.dataset["dragging"];
      putCarriedKeyDown(carried.current);
      carried.current = null;
      setDrag(null);
    };
    const stop = watchKeyDrag(all, {
      keyAt: (target) => {
        const chip = target.closest<HTMLElement>("[data-chip]"), key = target.closest<HTMLElement>("[data-key]");
        if (chip) return chip.getAttribute("aria-disabled") === "true" ? null : { id: chip.dataset["chip"]!, element: chip };
        return key && { id: key.dataset["key"]!, element: key, swipes: row.current! };
      },
      onLift: ({ id, element }, x) => {
        const source = keyOf(id) ?? null;
        carried.current = carryKey(row.current!, keys(), source, element, x);
        lifted = order();
        all.dataset["dragging"] = "";
        setPicked(null); setSaid(null); setDrag({ id, onBar: source !== null, off: true });
      },
      onMove: (_, x, y) => { track(x, y, true); },
      onDrop: ({ id }, x, y) => {
        const slot = track(x, y, false), stood = !!carried.current?.source, now = barNow();
        settle();
        const item = [...now.keyBarItems, ...ownKeys(now), ...KEY_PALETTE_BASIC, ...KEY_PALETTE_FUNCTION].find((one) => keyBarItemId(one) === id);
        // what another tab made of the bar meanwhile is not what the place was shown on
        if (!item || order() !== lifted) return;
        if (slot !== null) live.current.place(item, slot); else if (stood) live.current.apply({ type: "remove", id });
      },
      onCancel: settle,
    }, CARRIED);
    // a wheel turns the row sideways, and what it cannot follow any further is the page's
    const wheel = (event: WheelEvent): void => {
      const { current } = row, from = current?.scrollLeft;
      if (!current || event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      current.scrollLeft += event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_PX : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? current.clientWidth : 1);
      if (current.scrollLeft !== from) event.preventDefault();
    };
    const under = shell.current!;
    under.addEventListener("wheel", wheel, { passive: false });
    return () => { stop(); settle(); under.removeEventListener("wheel", wheel); };
  }, []);

  const at = items.findIndex((item) => keyBarItemId(item) === picked), chosen = items[at], onBar = new Set(items.map(keyBarItemId)), full = items.length >= KEY_BAR_ITEMS_MAX, room = mine.length < KEY_BAR_OWN_MAX;
  const walk = (event: KeyboardEvent<HTMLElement>, id: string): void => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const by = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : null, all = keys();
    if (by && event.shiftKey) { if (apply({ type: "shift", id, by })) next.current.focus = id; }
    else if (by) all[all.indexOf(event.currentTarget) + by]?.focus();
    else if (event.key === "Delete" || event.key === "Backspace") remove(id);
    else return;
    event.preventDefault();
  };
  const chip = (item: KeyBarItem, own = false) => {
    const id = keyBarItemId(item), name = nameOf(item, k.names), used = onBar.has(id);
    return <button type="button" key={id} {...use("keybar_turn")} data-chip={id} aria-pressed={used} aria-label={name} aria-disabled={!used && full || undefined} title={name} onClick={() => { if (used) apply({ type: "remove", id }); else place(item, items.length); }}
      className={`${CHIP} cursor-grab border-hair text-text ${ON} aria-disabled:cursor-default aria-disabled:text-dim not-aria-pressed:not-aria-disabled:hover:bg-hover ${own ? "rounded-e-none" : ""} ${drag?.id === id ? "opacity-35" : ""}`}><Face item={item} name={name} /></button>;
  };
  // one that has nothing to do stays a button: a disabled one drops the keyboard's place
  const tool = (label: string, Icon: LucideIcon, off: boolean, act: () => void, ref?: Ref<HTMLButtonElement>) => <button type="button" ref={ref} {...use("keybar_edit")} aria-label={label} title={label} aria-disabled={off || undefined} onClick={() => { if (!off) act(); }} className="grid size-11 flex-none place-items-center rounded-md text-text hover:bg-hover aria-disabled:cursor-default aria-disabled:text-dim aria-disabled:opacity-45 aria-disabled:hover:bg-transparent"><Icon size={18} aria-hidden="true" /></button>;
  const name = chosen ? nameOf(chosen, k.names) : "", wide = "w-full min-[481px]:w-97.5";
  return <div ref={root} className="flex h-full min-h-0 flex-col data-dragging:cursor-grabbing">
    <div className="flex min-h-0 flex-auto flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4 *:mx-auto *:w-full *:max-w-168 *:flex-none min-[641px]:*:px-4 [@media(max-height:480px)]:py-2">
      <Group title={k.basic}>{KEY_PALETTE_BASIC.map((item) => chip(item))}</Group>
      <Group title={k.functions}>{KEY_PALETTE_FUNCTION.map((item) => chip(item))}</Group>
      <Group title={k.mine}>
        {mine.map((item) => { const id = keyBarItemId(item), forget = k.forget(nameOf(item, k.names)); return <span key={id} className="inline-flex">{chip(item, true)}<button type="button" {...use("keybar_forget")} aria-label={forget} title={forget} onClick={() => apply({ type: "forget", id })} className="relative grid h-9 w-8.5 place-items-center rounded-e-sm border border-l-0 border-line bg-panel text-dim before:absolute before:-inset-y-1 before:inset-x-0 hover:bg-hover hover:text-strong"><X size={14} aria-hidden="true" /></button></span>; })}
        <button type="button" {...use("keybar_new")} aria-expanded={making} aria-disabled={!room && !making || undefined} onClick={() => { if (room || making) setMaking(!making); else setSaid({ text: k.fullMineNew }); }} className={`${CHIP} border-dashed border-line font-sans! text-dim hover:bg-hover aria-expanded:text-strong`}><Plus size={18} aria-hidden="true" />{k.newKey}</button>
      </Group>
      {making && <NewKey k={k} taken={new Set([...onBar, ...mine.map(keyBarItemId)])} add={(item) => { if (!room) setSaid({ text: k.fullMineNew }); else if (place(item, items.length)) setMaking(false); }} />}
      {layout === "custom" && <Group title={w.terminal.barStyle}>{KEY_BAR_CUSTOM_STYLES.map((style) => <button key={style} type="button" {...use("keybar_style")} aria-pressed={barStyle() === style} onClick={() => keepBarStyle(style)} className={`${CHIP} gap-2! border-hair px-3! font-sans! text-text ${ON} not-aria-pressed:hover:bg-hover`}>
        <span aria-hidden="true" className={`inline-flex h-3 w-8 gap-px border border-current p-px *:flex-1 *:bg-current *:opacity-45 ${style === "lean" ? "rounded-full *:rounded-full" : "border-x-0"}`}><i /><i /><i /></span>{style === "lean" ? w.terminal.lean : w.terminal.basic}</button>)}</Group>}
      {children}
    </div>
    <div className="flex flex-none flex-col items-center border-t border-hair bg-panel min-[481px]:pb-4">
      <div className={`flex min-h-11 items-center gap-1 px-2 ${wide}`}>
        <p role="status" className="line-clamp-2 min-w-0 flex-auto text-xs/tight text-dim">{said?.text ?? (chosen ? `${chosen.type === "panel" || chosen.type === "control" ? name : keyBarItemLabel(chosen)} · ${at + 1}/${items.length}` : k.hint)}</p>
        {chosen && <>{tool(k.left(name), ChevronLeft, at === 0, () => apply({ type: "shift", id: picked!, by: -1 }))}{tool(k.right(name), ChevronRight, at === items.length - 1, () => apply({ type: "shift", id: picked!, by: 1 }))}{tool(k.remove(name), Trash2, false, () => remove(picked!))}</>}
        <span className="h-4 w-px flex-none bg-line" aria-hidden="true" />
        {tool(k.undo, Undo2, undo.length === 0, undoLast, undoes)}{tool(k.restore, RotateCcw, layout === DEFAULT_KEY_BAR_LAYOUT, () => apply({ type: "reset" }))}
      </div>
      <div role="group" aria-label={k.preview} aria-describedby={hint} className={`flex flex-col overflow-hidden bg-panel min-[481px]:rounded-lg min-[481px]:border min-[481px]:border-hair-strong ${wide}`}>
        <div aria-hidden="true" style={{ background: colors.background, color: colors.foreground }} className={`relative h-16.5 px-3 py-2 font-mono text-sm [@media(max-height:480px)]:h-11 ${drag?.onBar ? "" : "[@media(max-height:480px)]:hidden"}`}>
          ~ $<i className="ml-[.5em] inline-block h-[1.1em] w-[.6em] align-text-bottom" style={{ background: colors.cursor }} />
          {drag?.onBar && <span className={`absolute inset-0 flex items-center justify-center gap-2 bg-raised font-sans ${drag.off ? "text-blocked" : "text-dim"}`}>{drag.off && <i className="absolute inset-0 bg-blocked-soft" />}<Trash2 size={18} className="relative" /><span className="relative">{k.drop}</span></span>}
        </div>
        <div ref={shell} className={`${barLook(floats)} ${floats ? "mb-2" : "pb-1.5"}`}>
          <button type="button" tabIndex={-1} aria-label={k.names["keyboard"]} onClick={() => setSaid({ text: k.pinned })} className={`${KEY} text-text ${keyLook(floats)}`}><Keyboard size={18} aria-hidden="true" /></button>
          <KeysRow at={row} floats={floats} count={items.length}>
            {items.map((item, i) => { const id = keyBarItemId(item); return <button key={id} type="button" {...use("keybar_pick")} data-key={id} data-picked={id === picked ? "" : undefined} aria-label={nameOf(item, k.names)} tabIndex={(chosen ? at : 0) === i ? 0 : -1}
              // the press of a mouse that only pulls the row along chooses nothing
              onMouseDown={(event) => event.preventDefault()} onClick={({ currentTarget }) => { currentTarget.focus(); setPicked(id); setSaid(null); }} onFocus={() => { if (!carried.current) setPicked(id); }} onKeyDown={(event) => walk(event, id)}
              className={`${KEY} cursor-grab! text-text ${keyLook(floats)} ${floats ? "data-picked:ring-1 data-picked:ring-accent data-picked:ring-inset" : "data-picked:border-accent"} data-picked:bg-accent-soft data-picked:text-strong in-data-dragging:cursor-grabbing! in-data-dragging:transition-transform motion-reduce:transition-none [&.is-lifted]:opacity-0`}><Face item={item} /></button>; })}
          </KeysRow>
        </div>
        <p id={hint} hidden>{k.walk}</p>
      </div>
    </div>
  </div>;
}
