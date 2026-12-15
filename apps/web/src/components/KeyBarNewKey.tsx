import { useState } from "react";
import { Plus, X } from "lucide-react";

import { isKeyBarText, KEY_BAR_KEYS, KEY_BAR_LABEL_MAX, KEY_BAR_STEPS_MAX, KEY_BAR_TEXT_MAX, keyBarInputSequence, keyBarItemId, keyBarItemLabel, keyBarLabel, type KeyBarItem, type KeyBarStep } from "../lib/keyBar.ts";
import { NO_STICKY_MODIFIERS, type StickyModifiers } from "../lib/keys.ts";
import { useT } from "../lib/i18n.ts";
import { Segmented, Toggle } from "./SettingsControls.tsx";

const MODIFIERS: readonly (keyof StickyModifiers)[] = ["ctrl", "alt", "shift"];
const MODIFIER_CAPS: Record<keyof StickyModifiers, string> = { ctrl: "Ctrl", alt: "Alt", shift: "Shift" };
const CHARACTER_KEY = "character";
const COMBO_KEYS = KEY_BAR_KEYS.filter((key) => !key.startsWith("ctrl-") && key !== "BackTab" && !["pipe", "tilde", "slash"].includes(key));

type Kind = "text" | "keys";

export function KeyBarNewKey({ taken, onAdd }: { taken: ReadonlySet<string>; onAdd: (item: KeyBarItem) => void }) {
  const t = useT();
  const [kind, setKind] = useState<Kind>("text");
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [enter, setEnter] = useState(true);
  const [baseKey, setBaseKey] = useState<string>("ArrowLeft");
  const [character, setCharacter] = useState("");
  const [modifiers, setModifiers] = useState<StickyModifiers>(NO_STICKY_MODIFIERS);
  // the keys a sequence presses before the one being chosen (Ctrl+B, then T)
  const [chain, setChain] = useState<KeyBarStep[]>([]);

  const label = keyBarLabel(name);
  const named = label === undefined ? {} : { label };
  const base = baseKey === CHARACTER_KEY ? character : baseKey;
  const characterValid = baseKey !== CHARACTER_KEY || ([...character].length === 1 && keyBarInputSequence(character, false) !== null);
  const step: KeyBarStep = { key: base, modifiers };
  const keys: KeyBarItem = chain.length === 0 ? { type: "key", ...step } : { type: "steps", steps: [...chain, step] };
  const item: KeyBarItem = kind === "text" ? { type: "text", text, enter, ...named } : { ...keys, ...named };
  const valid = kind === "text" ? isKeyBarText(text) : characterValid && base !== "";
  const exists = valid && taken.has(keyBarItemId(item));

  const lineClass =
    "key-bar-new-key-line flex flex-wrap items-end gap-2 [&>.settings-toggle]:self-center [&>.settings-label]:flex-auto [&>.settings-label]:self-center [&>.key-bar-new-key-field]:flex-[1_1_8rem] [&_.btn]:flex-none [&_.btn]:min-h-[var(--touch-target)]";
  const fieldClass = "key-bar-new-key-field flex flex-col gap-1 min-w-0 [&_.input]:w-full [&_.input]:min-w-0";

  return (
    <form className="key-bar-new-key flex flex-col gap-2 max-w-[28rem] p-3 border border-border rounded-md [&>.segmented]:self-start" onSubmit={(event) => {
      event.preventDefault();
      if (valid && !exists) onAdd(item);
    }}>
      <Segmented<Kind> label={t("New key")} value={kind} onChange={setKind} options={[{ value: "text", label: t("Text key") }, { value: "keys", label: t("Custom combination") }]} />
      {kind === "text" ? <>
        <label className={fieldClass}>
          <span className="settings-label">{t("Text to type")}</span>
          <input className="input" value={text} maxLength={KEY_BAR_TEXT_MAX} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => setText(event.target.value)} />
        </label>
        <div className={lineClass}>
          <Toggle label={t("Press Enter after it")} checked={enter} onChange={setEnter} />
          <span className="settings-label" aria-hidden="true">{t("Press Enter after it")}</span>
        </div>
      </> : <>
        <div className={lineClass} role="group" aria-label={t("Combination modifiers")}>
          {MODIFIERS.map((modifier) => <button type="button" className="key-bar-new-key-modifier min-w-[var(--touch-target)] h-[var(--touch-target)] px-2 bg-transparent border border-border rounded-sm text-text-dim font-mono text-sm cursor-pointer touch-manipulation aria-pressed:bg-accent-tint aria-pressed:border-accent aria-pressed:text-text-strong aria-pressed:font-[var(--fw-selected)]" key={modifier} aria-pressed={modifiers[modifier]} onClick={() => setModifiers((current) => ({ ...current, [modifier]: !current[modifier] }))}>{MODIFIER_CAPS[modifier]}</button>)}
        </div>
        <div className={lineClass}>
          <label className={fieldClass}>
            <span className="settings-label">{t("Base key")}</span>
            <select className="input" value={baseKey} onChange={(event) => setBaseKey(event.target.value)}>
              {COMBO_KEYS.map((key) => <option value={key} key={key}>{keyBarItemLabel({ type: "key", key })}</option>)}
              <option value={CHARACTER_KEY}>{t("Single character")}</option>
            </select>
          </label>
          {baseKey === CHARACTER_KEY && <label className={fieldClass}>
            <span className="settings-label">{t("Character")}</span>
            <input className="input" value={character} maxLength={2} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => setCharacter(event.target.value)} />
          </label>}
        </div>
        <div className={lineClass}>
          <span className="key-bar-new-key-preview flex-auto self-center min-w-0 [overflow-wrap:anywhere] text-text-strong font-mono text-sm" aria-live="polite">{characterValid ? keyBarItemLabel(keys) : t("Enter one character.")}</span>
          {chain.length > 0 && <button type="button" className="icon-button" aria-label={t("Start the sequence again")} title={t("Start the sequence again")} onClick={() => setChain([])}><X aria-hidden="true" /></button>}
          <button type="button" className="btn btn-ghost" disabled={chain.length + 1 >= KEY_BAR_STEPS_MAX || !valid} onClick={() => {
            setChain((current) => [...current, step]);
            setModifiers(NO_STICKY_MODIFIERS);
            setCharacter("");
          }}><Plus aria-hidden="true" />{t("Then another key")}</button>
        </div>
      </>}
      <div className={lineClass}>
        <label className={fieldClass}>
          <span className="settings-label">{t("Key name (optional)")}</span>
          <input className="input" value={name} maxLength={KEY_BAR_LABEL_MAX} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => setName(event.target.value)} />
        </label>
        <button type="submit" className="btn" disabled={!valid || exists}><Plus aria-hidden="true" />{exists ? t("Already added") : kind === "text" ? t("Add text key") : t("Add combination")}</button>
      </div>
    </form>
  );
}
