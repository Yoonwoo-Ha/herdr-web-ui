import { useEffect, useRef, useState } from "react";
import { choosing, composes, type Key, KEYS, MAC, nameOf, ownKey, usualOf, whole, withChord, written } from "./keys.ts";
import { BTN, Card, Choice, Row } from "./settings-parts.tsx";
import { set, settings } from "./settings.ts";
import { keptAs, LISTED, riskOf } from "./shortcut-rules.ts";
import { t } from "./words.ts";
import type { SettingsWords } from "./words/settings/en.ts";

/** In the order of today's settings, and then what only these screens do. */
const ORDER: readonly Key[] = ["search", "find", "face", "write", "quote", "up", "down", "list", "begin", "newTab", "renameTab", "splitRight", "splitDown", "zoom", "closePane", "closeTab", "reopen", "paneBefore", "paneAfter", "tabBefore", "tabAfter", "workspaceBefore", "workspaceAfter", "agentBefore", "agentAfter", "settings", "waiting", "mine"];
const NAMES: Readonly<Record<string, string>> = MAC ? { ctrl: "⌃", alt: "⌥", meta: "⌘", shift: "Shift" } : { ctrl: "Ctrl", alt: "Alt", meta: "Meta", shift: "Shift" };
const SHORT: Readonly<Record<string, string>> = { ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Shift: "⇧" };
/** The keys of a chord as they are written, ⌘ before Shift. */
const partsOf = (chord: string): string[] => chord.replace(/^shift\+meta\+/, "meta+shift+").split("+").map((key) => NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key));
const short = (chord: string): string => partsOf(chord).map((key) => SHORT[key] ?? key).join("+");
const HELD_ALONE = new Set(["Shift", "Control", "Meta", "Alt", "AltGraph", "OS"]);
/** Programs in a terminal have no use for this one where it does something: it needs a mark in a chat. */
const riskFor = (key: Key, value: string): "terminal" | "browser" | null => { const risk = riskOf(value, MAC); return risk === "terminal" && key === "quote" ? null : risk; };
const isTaken = (key: Key, chord: string): boolean => { const by = withChord(chord); return by !== undefined && by !== key; };

/** Settings → Shortcuts. The keys are kept on this device, for both clients. */
export function ShortcutsPage({ w }: { w: SettingsWords }) {
  const o = w.old, s = w.shortcuts, [asks, setAsks] = useState<{ key: Key; problem?: string } | null>(null), [sure, setSure] = useState<{ key: Key; value: string } | null>(null), buttons = useRef(new Map<Key, HTMLButtonElement>());
  /** `undefined` is the usual one again. */
  const choose = (key: Key, value: string | null | undefined): void => {
    const { [KEYS[key][1]!]: _, ...others } = settings.keys;
    set("shortcutOverrides", value === undefined ? others : { ...others, [KEYS[key][1]!]: value });
  };
  const settle = (key: Key): void => { setSure(null); buttons.current.get(key)?.focus(); };
  /** Another window may have given it to something else since it was pressed: then it is asked for once more. */
  const sureOf = (key: Key, value: string): void => { settle(key); if (isTaken(key, whole(value))) setAsks({ key, problem: s.taken }); else choose(key, value); };
  const asked = asks?.key;
  useEffect(() => {
    if (!asked) return;
    choosing.now = true;
    const problem = (problem: string): void => setAsks({ key: asked, problem });
    const hear = (event: KeyboardEvent): void => {
      if (composes(event) || HELD_ALONE.has(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      if (event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) return setAsks(null);
      const kept = keptAs(event, nameOf(event), MAC);
      if ("problem" in kept) return problem(kept.problem === "chord" ? MAC ? s.chordMac : s.chord : s[kept.problem]);
      if (isTaken(asked, whole(kept.value))) return problem(s.taken);
      setAsks(null);
      if (riskFor(asked, kept.value)) setSure({ key: asked, value: kept.value }); else choose(asked, kept.value);
    };
    // whoever goes on to another field writes there
    const leave = ({ target }: FocusEvent): void => { if (target !== buttons.current.get(asked)) setAsks(null); };
    window.addEventListener("keydown", hear, true); document.addEventListener("focusin", leave);
    return () => { choosing.now = false; window.removeEventListener("keydown", hear, true); document.removeEventListener("focusin", leave); };
  }, [asked]);
  const warns = (key: Key, value: string): string | undefined => { const risk = riskFor(key, value); return risk ? s[risk](short(whole(value))) : undefined; };
  const row = (key: Key) => {
    const own = ownKey(key), usual = usualOf(key), its = written(key) === undefined ? null : own ? whole(own) : usual, lost = usual !== null && isTaken(key, usual), label = s.names[key];
    const on = asks?.key === key, waits = sure?.key === key ? sure.value : null, caps = its === null || waits !== null ? null : <Caps chord={its} />;
    // only these screens have it, so there is no name to keep another key under. Today's settings, which do not know it, may have given its key away
    if (KEYS[key][1] === null) return <Row key={key} label={label} wide>{its === null ? <span className="text-sm text-dim">{w.off}</span> : <Caps chord={its} said />}</Row>;
    const note = on ? asks.problem ?? s.press : waits !== null ? warns(key, waits) : own ? warns(key, own) : undefined;
    const options = [
      { value: "default", label: usual === null ? w.off : short(usual), disabled: lost },
      ...usual === null ? [] : [{ value: "off", label: w.off }],
      ...own && !LISTED.includes(own) ? [{ value: own, label: short(whole(own)) }] : [],
      ...LISTED.map((one) => { const taken = isTaken(key, whole(one)), label = short(whole(one)); return { value: one, label: taken ? `${label} — ${s.taken}` : label, disabled: taken }; }),
    ];
    return <Row key={key} label={label} wide note={note && <span role="status">{note}</span>} keywords={own ? warns(key, own) : undefined} undo={own !== undefined && !lost && (() => choose(key, undefined))}>
      <span data-whole="" className={`flex min-w-0 items-center gap-2 sheet:w-full sheet:flex-wrap ${waits !== null ? "justify-end" : ""}`}>{caps}
      <button type="button" ref={(button) => { if (button) buttons.current.set(key, button); else buttons.current.delete(key); }} aria-pressed={on} aria-label={s.recordFor(label)} className={`${BTN} aria-pressed:border-accent aria-pressed:text-strong`} onClick={() => { setSure(null); setAsks(on ? null : { key }); }}>{on ? s.pressing : o.record}</button>
      {waits !== null ? <><button type="button" className={BTN} onClick={() => sureOf(key, waits)}>{s.saveAnyway}</button><button type="button" className={BTN} onClick={() => settle(key)}>{t.cancel}</button></>
        : <span className="w-38 sheet:flex-1"><Choice label={label} value={own ?? (usual === null || its !== null ? "default" : "off")} options={options} stretch onChange={(value) => choose(key, value === "default" ? undefined : value === "off" ? null : value)} /></span>}</span>
    </Row>;
  };
  return <>
    <Card>{ORDER.map(row)}</Card>
    <div><button type="button" className={BTN} onClick={() => { setSure(null); setAsks(null); set("shortcutOverrides", {}); }}>{o.resetShortcuts}</button></div>
  </>;
}

/** `said`: nothing beside them tells a screen reader which they are. */
const Caps = ({ chord, said = false }: { chord: string; said?: boolean }) => <span className="inline-flex items-center gap-1" aria-hidden={!said}>{partsOf(chord).map((key) => <kbd key={key} className="grid min-h-4.5 place-items-center rounded-xs bg-key px-1 font-mono text-xs leading-none font-medium text-dim">{SHORT[key] && key !== "Shift" ? SHORT[key] : key}</kbd>)}</span>;
