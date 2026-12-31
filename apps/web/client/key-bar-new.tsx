import { Plus, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { isKeyBarText, KEY_BAR_KEYS, KEY_BAR_LABEL_MAX, KEY_BAR_STEPS_MAX, KEY_BAR_TEXT_MAX, keyBarInputSequence, type KeyBarItem, keyBarItemId, keyBarItemLabel, keyBarLabel, type KeyBarStep, NO_MODIFIER_LATCH } from "../../../packages/terminal/index.ts";
import { BTN, BTN_GHOST, Choice, INPUT, Segmented, Toggle } from "./settings-parts.tsx";
import { use } from "./used.ts";
import type { SettingsWords } from "./words/settings/en.ts";

const NONE = NO_MODIFIER_LATCH.held, HELD = [["ctrl", "Ctrl"], ["alt", "Alt"], ["shift", "Shift"]] as const, ONE = "character";
/** What a combination is made of; those left out are one already, or a letter. */
const BASES = KEY_BAR_KEYS.filter((key) => !/^(?:ctrl-.*|BackTab|pipe|tilde|slash)$/.test(key));
const LINE = "flex flex-wrap items-end gap-2 [&>label]:flex-[1_1_8rem]", LABEL = "text-sm font-medium text-strong sheet:text-base";
const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="flex min-w-0 flex-col gap-1"><span className={LABEL}>{label}</span>{children}</label>;
const Typed = ({ value, most, change }: { value: string; most: number; change: (value: string) => void }) => <input className={`${INPUT} w-full`} value={value} maxLength={most} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => change(event.target.value)} />;

/** Makes a key: one that types a text, or some pressed one after the other. */
export function NewKey({ k, taken, add }: { k: SettingsWords["keyBar"]; taken: ReadonlySet<string>; add: (item: KeyBarItem) => void }) {
  const [kind, setKind] = useState<"text" | "keys">("text"), [name, setName] = useState(""), [text, setText] = useState(""), [enter, setEnter] = useState(true);
  const [base, setBase] = useState("ArrowLeft"), [character, setCharacter] = useState(""), [modifiers, setModifiers] = useState(NONE), [before, setBefore] = useState<readonly KeyBarStep[]>([]);
  const label = keyBarLabel(name), named = label === undefined ? {} : { label }, single = base === ONE, whole = !single || (Array.from(character).length === 1 && keyBarInputSequence(character, false) !== null);
  const step: KeyBarStep = { key: single ? character : base, modifiers }, keys: KeyBarItem = before.length ? { type: "steps", steps: [...before, step] } : { type: "key", ...step };
  const item: KeyBarItem = kind === "text" ? { type: "text", text, enter, ...named } : { ...keys, ...named }, valid = kind === "text" ? isKeyBarText(text) : whole, exists = valid && taken.has(keyBarItemId(item));
  return <form className="flex max-w-112 flex-col items-stretch gap-2 rounded-md border border-line p-3" onSubmit={(event) => { event.preventDefault(); if (valid && !exists) add(item); }}>
    <div className="self-start"><Segmented label={k.newKey} value={kind} onChange={setKind} options={[{ value: "text", label: k.textKey }, { value: "keys", label: k.combination }]} /></div>
    {kind === "text" ? <>
      <Field label={k.text}><Typed value={text} most={KEY_BAR_TEXT_MAX} change={setText} /></Field>
      <div className="flex items-center gap-2"><Toggle label={k.enter} checked={enter} onChange={setEnter} /><span className={LABEL} aria-hidden="true">{k.enter}</span></div>
    </> : <>
      <div role="group" aria-label={k.modifiers} className={LINE}>{HELD.map(([one, cap]) => <button key={one} type="button" aria-pressed={modifiers[one]} onClick={() => setModifiers({ ...modifiers, [one]: !modifiers[one] })} className="h-11 min-w-11 rounded-sm border border-line px-2 font-mono text-sm text-dim aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:font-semibold aria-pressed:text-strong">{cap}</button>)}</div>
      <div className={LINE}>
        <div className="flex min-w-0 flex-[1_1_8rem] flex-col gap-1"><span className={LABEL} aria-hidden="true">{k.base}</span><Choice label={k.base} value={base} stretch onChange={setBase} options={[...BASES.map((key) => ({ value: key, label: keyBarItemLabel({ type: "key", key }) })), { value: ONE, label: k.single }]} /></div>
        {single && <Field label={k.character}><Typed value={character} most={2} change={setCharacter} /></Field>}
      </div>
      <div className={`${LINE} items-center!`}>
        <span aria-live="polite" className="min-w-0 flex-auto font-mono text-sm wrap-anywhere text-strong">{whole ? keyBarItemLabel(keys) : k.enterOne}</span>
        {before.length > 0 && <button type="button" aria-label={k.again} title={k.again} onClick={() => setBefore([])} className="grid size-8.5 place-items-center rounded-md hover:bg-hover touch:size-11"><X size={18} aria-hidden="true" /></button>}
        <button type="button" className={BTN_GHOST} disabled={before.length + 1 >= KEY_BAR_STEPS_MAX || !valid} onClick={() => { setBefore([...before, step]); setModifiers(NONE); setCharacter(""); }}><Plus size={16} aria-hidden="true" />{k.then}</button>
      </div>
    </>}
    <div className={LINE}><Field label={k.name}><Typed value={name} most={KEY_BAR_LABEL_MAX} change={setName} /></Field><button type="submit" {...use("keybar_add_own")} className={BTN} disabled={!valid || exists}><Plus size={16} aria-hidden="true" />{exists ? k.already : kind === "text" ? k.addText : k.addCombination}</button></div>
  </form>;
}
