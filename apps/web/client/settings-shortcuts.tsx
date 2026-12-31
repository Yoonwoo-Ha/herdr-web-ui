import { useEffect, useRef, useState } from "react";
import { HERDR_PREFIX_ACTIONS } from "./herdr-binding.ts";
import { HOLD } from "./hold-key.ts";
import { nameOf } from "./key-name.ts";
import { choosing, composes, type Key, KEYS, MAC, ownKey, usualOf, whole, withChord, written } from "./keys.ts";
import { AT_ROW, BTN, BTN_GHOST, Card, Choice, Row, SwitchRow } from "./settings-parts.tsx";
import { set, settings } from "./settings.ts";
import { keptAs, LISTED, riskOf, ROWS } from "./shortcut-rules.ts";
import { use } from "./used.ts";
import { t } from "./words.ts";
import type { SettingsWords } from "./words/settings/en.ts";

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
  /** Keeps it by the name that both clients have for what it does. `undefined` is the usual one again. */
  const keep = (name: string, value: string | null | undefined): void => {
    const { [name]: _, ...others } = settings.keys;
    set("shortcutOverrides", value === undefined ? others : { ...others, [name]: value });
  };
  const choose = (key: Key, value: string | null | undefined): void => keep(KEYS[key][1]!, value);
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
  const face = (chord: string | null) => chord === null ? <span className="text-sm text-dim">{s.none}</span> : <Caps chord={chord} />;
  /** It has no other key than its own. */
  const hold = () => {
    const isOff = settings.keys[HOLD.name] === null;
    return <Row key="hold" label={s.names.hold} wide undo={isOff && (() => keep(HOLD.name, undefined))}><span data-whole="" className="flex min-w-0 justify-end"><Choice label={s.names.hold} value={isOff ? "off" : "default"} face={face(isOff ? null : HOLD.chord)} options={[{ value: "default", label: short(HOLD.chord) }, { value: "off", label: w.off }]} onChange={(value) => keep(HOLD.name, value === "off" ? null : undefined)} /></span></Row>;
  };
  const row = (key: Key) => {
    const own = ownKey(key), usual = usualOf(key), its = written(key) === undefined ? null : own ? whole(own) : usual, lost = usual !== null && isTaken(key, usual), label = s.names[key];
    const on = asks?.key === key, waits = sure?.key === key ? sure.value : null;
    // only these screens have it, so there is no name to keep another key under. Today's settings, which do not know it, may have given its key away
    if (KEYS[key][1] === null) return <Row key={key} label={label}><span className="pr-7">{its === null ? <span className="text-sm text-dim">{s.none}</span> : <Caps chord={its} said />}</span></Row>;
    const note = on ? asks.problem ?? s.press : waits !== null ? warns(key, waits) : own ? warns(key, own) : undefined;
    const options = [
      { value: "default", label: usual === null ? w.off : short(usual), disabled: lost },
      ...usual === null ? [] : [{ value: "off", label: w.off }],
      ...own && !LISTED.includes(own) ? [{ value: own, label: short(whole(own)) }] : [],
      ...LISTED.map((one) => { const taken = isTaken(key, whole(one)), label = short(whole(one)); return { value: one, label: taken ? `${label} — ${s.taken}` : label, disabled: taken }; }),
    ];
    return <Row key={key} label={label} wide note={note && <span role="status">{note}</span>} keywords={own ? warns(key, own) : undefined} undo={own !== undefined && !lost && (() => choose(key, undefined))}>
      <span data-whole="" className="flex min-w-0 flex-wrap items-center justify-end gap-1">
        <button type="button" ref={(button) => { if (button) buttons.current.set(key, button); else buttons.current.delete(key); }} {...use("settings_record_key")} aria-pressed={on} aria-label={s.recordFor(label)} className={on ? `${BTN} border-accent` : `${BTN_GHOST} text-dim ${waits === null ? AT_ROW : ""}`} onClick={() => { setSure(null); setAsks(on ? null : { key }); }}>{on ? s.pressing : o.record}</button>
        {waits !== null ? <><button type="button" className={BTN} onClick={() => sureOf(key, waits)}>{s.saveAnyway}</button><button type="button" className={BTN} onClick={() => settle(key)}>{t.cancel}</button></>
          : <Choice label={label} value={own ?? (usual === null || its !== null ? "default" : "off")} face={face(its)} options={options} onChange={(value) => choose(key, value === "default" ? undefined : value === "off" ? null : value)} />}
      </span>
    </Row>;
  };
  return <>
    <Card>{ROWS.map((key) => key === "hold" ? hold() : row(key))}</Card>
    {Object.keys(settings.keys).length > 0 && <div><button type="button" className={BTN} onClick={() => { setSure(null); setAsks(null); set("shortcutOverrides", {}); }}>{o.resetShortcuts}</button></div>}
    <HerdrKeys w={w} />
  </>;
}

/** herdr's own keys, as the config.toml of this page's PC has them. */
function HerdrKeys({ w }: { w: SettingsWords }) {
  const { herdr, names } = w.shortcuts, on = settings.herdrKeys, [found, setFound] = useState<{ prefixes: readonly string[]; rows: readonly (readonly [label: string, keys: readonly string[]])[] } | string | null>(null);
  useEffect(() => {
    if (!on) return setFound(null);
    let over = false;
    const read = async (): Promise<typeof found> => {
      const [part, { mapOf }] = await Promise.all([import("./herdr-keys.ts"), import("./herdr-chords.ts")]), keys = await part.herdrKeys();
      if (!keys) return herdr.untold;
      if (!mapOf(keys)) return herdr.unusable;
      const rows = new Map<string, string[]>();
      for (const action of HERDR_PREFIX_ACTIONS) { const key = part.keyFor(action), label = key ? names[key] : herdr.tabs; if (keys.bindings[action].length > 0) rows.set(label, [...rows.get(label) ?? [], ...keys.bindings[action]]); }
      return { prefixes: keys.prefixes, rows: [...rows] };
    };
    let asked = 0;
    const show = (): void => { const mine = ++asked; read().catch(() => herdr.untold).then((now) => { if (!over && mine === asked) setFound(now); }, () => {}); };
    show();
    // they may have changed them there meanwhile, and what they press is read again then as well
    window.addEventListener("focus", show);
    return () => { over = true; window.removeEventListener("focus", show); };
  }, [on]);
  return <Card title={herdr.title} group="herdr-keys">
    <SwitchRow label={herdr.use} help={herdr.help} usual={false} checked={on} onChange={(v) => set("herdrPrefixKeys", v)} />
    {typeof found === "string" ? <p role="status" className="px-4 py-2.5 text-sm text-dim">{found}</p> : found && <>
      <Row label={herdr.prefix}><Written keys={found.prefixes} /></Row>
      {found.rows.map(([label, keys]) => <Row key={label} label={label}><Written keys={keys} /></Row>)}
    </>}
  </Card>;
}
/** As they are written there. */
const Written = ({ keys }: { keys: readonly string[] }) => <span className="flex flex-wrap justify-end gap-1">{keys.map((key) => <kbd key={key} className={KBD}>{key}</kbd>)}</span>;

const KBD = "grid h-5.5 min-w-5.5 place-items-center rounded-xs bg-key px-1.5 font-mono text-xs leading-none text-text";
/** `said`: nothing beside them tells a screen reader which they are. */
const Caps = ({ chord, said = false }: { chord: string; said?: boolean }) => <span className="inline-flex items-center gap-1" aria-hidden={!said}>{partsOf(chord).map((key) => <kbd key={key} className={KBD}>{SHORT[key] && key !== "Shift" ? SHORT[key] : key}</kbd>)}</span>;
