import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronDown, ChevronUp, FoldVertical, GripVertical, Hand, History, Keyboard, MessageSquareText, Move, Paperclip, Plus, TextQuote, Vibrate, X } from "lucide-react";

import "./KeyBarSettings.css";

import { chooseKeyBarLayout, DEFAULT_KEY_BAR_ITEMS, isKeyBarText, KEY_BAR_ITEMS_MAX, KEY_BAR_KEYS, KEY_BAR_LABEL_MAX, KEY_BAR_LEAN_ITEMS, KEY_BAR_PANELS, KEY_BAR_STEPS_MAX, KEY_BAR_TEXT_MAX, keyBarInputSequence, keyBarItemId, keyBarItemLabel, keyBarLabel, keyBarLayoutOf, type KeyBarItem, type KeyBarLayout, type KeyBarPanel, type KeyBarStep } from "../lib/keyBar.ts";
import { NO_STICKY_MODIFIERS, type StickyModifiers } from "../lib/keys.ts";
import { loadSettings, useSettings } from "../lib/settings.ts";
import { useT } from "../lib/i18n.ts";
import { edgeScrollStep, rowAt } from "../lib/touchReorder.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { Segmented, SettingsBare, SettingsGroup, SettingsRow, Toggle } from "./SettingsControls.tsx";

const MODIFIERS: readonly (keyof StickyModifiers)[] = ["ctrl", "alt", "shift"];
const MODIFIER_CAPS: Record<keyof StickyModifiers, string> = { ctrl: "Ctrl", alt: "Alt", shift: "Shift" };
const CHARACTER_KEY = "character";

function PhonePreview({ keyboard, bar }: { keyboard: boolean; bar: "keys" | "folded" }) {
  return (
    <span className="key-bar-phone" data-keyboard={keyboard ? "up" : "down"} data-bar={bar}>
      <span className="key-bar-phone-screen" />
      <span className="key-bar-phone-bar" />
      <span className="key-bar-phone-keyboard" />
    </span>
  );
}


/** a layout on a tiny phone: a terminal, the bar as the phone draws it (Lean floats as one rounded row, the others
 *  sit flat and run off the edge where they scroll, the keyboard key pinned at the end), and the keyboard under it */
function LayoutPreview({ items, floating }: { items: readonly KeyBarItem[]; floating: boolean }) {
  // the row slides like the phone's: a finger scrolls it natively, a mouse drags it
  const drag = useRef<{ x: number; left: number } | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    if (event.pointerType !== "mouse") return;
    drag.current = { x: event.clientX, left: event.currentTarget.scrollLeft };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    if (drag.current !== null) event.currentTarget.scrollLeft = drag.current.left - (event.clientX - drag.current.x);
  };
  const stop = (): void => { drag.current = null; };
  return (
    <span className="key-bar-mock" data-floating={floating ? "" : undefined} aria-hidden="true">
      <span className="key-bar-mock-screen">
        <span className="key-bar-mock-line" /><span className="key-bar-mock-line" /><span className="key-bar-mock-line" />
      </span>
      <span className="key-bar-mock-bar">
        <span className="key-bar-mock-row" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={stop} onPointerCancel={stop}>
          {items.map((item) => (
            <span className="key-bar-mock-cap" key={keyBarItemId(item)}>
              {item.type === "panel" ? item.panel === "arrows" ? <Move /> : item.panel === "replies" ? <TextQuote /> : <History /> : keyBarItemLabel(item)}
            </span>
          ))}
        </span>
        <span className="key-bar-mock-cap"><Keyboard /></span>
      </span>
      <span className="key-bar-mock-keyboard" />
    </span>
  );
}

/** Settings → Terminal's key bar layouts: Lean, All keys, or the custom bar the editor holds */
export function KeyBarLayouts({ onEdit }: { onEdit: () => void }) {
  const t = useT();
  const { settings, update } = useSettings();
  const current = keyBarLayoutOf(settings.keyBarItems);
  const customItems = current === "custom" ? settings.keyBarItems : settings.keyBarCustomItems;
  const choose = (layout: KeyBarLayout): void => {
    if (layout === "custom" && customItems === null) {
      onEdit();
      return;
    }
    // from what is stored now: another tab may have saved a custom bar since this one rendered
    const stored = loadSettings();
    if (layout !== keyBarLayoutOf(stored.keyBarItems)) update(chooseKeyBarLayout(layout, stored.keyBarItems, stored.keyBarCustomItems));
  };
  return <Segmented<KeyBarLayout> label={t("Key bar layout")} value={current} onChange={choose} options={[
    { value: "lean", label: t("Lean|key bar layout") },
    { value: "full", label: t("All keys|key bar layout") },
    { value: "custom", label: t("Custom|key bar layout") },
  ]} />;
}

/** the chosen layout on the bottom of a phone, near its real size, under Settings → Terminal's layout row */
export function KeyBarLayoutPreview() {
  const { settings } = useSettings();
  const current = keyBarLayoutOf(settings.keyBarItems);
  return (
    <div className="key-bar-preview">
      <LayoutPreview items={current === "lean" ? KEY_BAR_LEAN_ITEMS : current === "full" ? DEFAULT_KEY_BAR_ITEMS : settings.keyBarItems} floating={current === "lean"} />
    </div>
  );
}

export function KeyBarToggles() {
  const t = useT();
  const { settings, update } = useSettings();
  const touch = useMediaQuery("(pointer: coarse)");
  if (!touch) return null;
  // iOS has no vibration for a web page: the row is offered where it can work
  const vibrates = typeof navigator.vibrate === "function";
  return (
    <SettingsBare.Provider value={true}>
      <SettingsGroup>
        <SettingsRow label={t("Don't open the keyboard when tapping the terminal")} description={t("On this device, a tap on the terminal no longer brings up the keyboard; the key bar's keyboard key shows and hides it.")} icon={Keyboard} preview={<PhonePreview keyboard={!settings.terminalKeyboardOnRequest} bar="keys" />} reset={["terminalKeyboardOnRequest"]} keywords={t("Keyboard only from the key bar")}>
          <Toggle label={t("Don't open the keyboard when tapping the terminal")} checked={settings.terminalKeyboardOnRequest} onChange={(terminalKeyboardOnRequest) => update({ terminalKeyboardOnRequest })} />
        </SettingsRow>
        <SettingsRow label={t("Hide the key bar in the input line")} description={t("On this device, with Input line chosen, the key bar stays folded under the line until its Terminal keys button opens it.")} icon={FoldVertical} preview={<PhonePreview keyboard bar={settings.terminalFoldKeyBar ? "folded" : "keys"} />} reset={["terminalFoldKeyBar"]} keywords={t("Fold the key bar")}>
          <Toggle label={t("Hide the key bar in the input line")} checked={settings.terminalFoldKeyBar} onChange={(terminalFoldKeyBar) => update({ terminalFoldKeyBar })} />
        </SettingsRow>
        <SettingsRow label={t("Attach files button")} description={t("Adds a button that picks files on this device, uploads them to the PC and puts their paths in the terminal. It sits in the input line, or in the key bar while you type directly.")} icon={Paperclip} reset={["terminalAttachButton"]}>
          <Toggle label={t("Attach files button")} checked={settings.terminalAttachButton} onChange={(terminalAttachButton) => update({ terminalAttachButton })} />
        </SettingsRow>
        <SettingsRow label={t("Keys over the keyboard in Chat")} description={t("While you type in Chat, a row of Esc, Tab, arrows and Enter sits over the keyboard, to pick from an agent's menu or stop it without going to the terminal.")} icon={MessageSquareText} reset={["chatKeyRow"]}>
          <Toggle label={t("Keys over the keyboard in Chat")} checked={settings.chatKeyRow} onChange={(chatKeyRow) => update({ chatKeyRow })} />
        </SettingsRow>
        <SettingsRow label={t("Double-tap the terminal to paste")} description={t("Two quick taps anywhere on the terminal paste, like the key bar's Paste key.")} icon={Hand} reset={["terminalDoubleTapPaste"]}>
          <Toggle label={t("Double-tap the terminal to paste")} checked={settings.terminalDoubleTapPaste} onChange={(terminalDoubleTapPaste) => update({ terminalDoubleTapPaste })} />
        </SettingsRow>
        {vibrates && <SettingsRow label={t("Vibrate on key press")} description={t("A short buzz on each key bar key.")} icon={Vibrate} reset={["keyBarHaptics"]}>
          <Toggle label={t("Vibrate on key press")} checked={settings.keyBarHaptics} onChange={(keyBarHaptics) => update({ keyBarHaptics })} />
        </SettingsRow>}
      </SettingsGroup>
    </SettingsBare.Provider>
  );
}

export function KeyBarSettings() {
  const t = useT();
  const panelName = (panel: KeyBarPanel): string => panel === "arrows" ? t("Arrow pad") : panel === "replies" ? t("Quick replies") : t("History");
  const { settings, update } = useSettings();
  const items = settings.keyBarItems;
  const ids = new Set(items.map(keyBarItemId));
  const available = KEY_BAR_KEYS.filter((key) => !ids.has(keyBarItemId({ type: "key", key })));
  const [chosenKey, setChosenKey] = useState<string>(available[0] ?? "");
  const comboKeys = KEY_BAR_KEYS.filter((key) => !key.startsWith("ctrl-") && key !== "BackTab" && !["pipe", "tilde", "slash"].includes(key));
  const [comboKey, setComboKey] = useState<string>("ArrowLeft");
  const [character, setCharacter] = useState("");
  const [comboModifiers, setComboModifiers] = useState<StickyModifiers>(NO_STICKY_MODIFIERS);
  // the keys a sequence sends before the one being chosen (Ctrl+B, then T)
  const [chain, setChain] = useState<KeyBarStep[]>([]);
  const [comboLabel, setComboLabel] = useState("");
  const [textLabel, setTextLabel] = useState("");
  const [text, setText] = useState("");
  const [textEnter, setTextEnter] = useState(true);
  const full = items.length >= KEY_BAR_ITEMS_MAX;
  const listRef = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);

  useEffect(() => {
    const list = listRef.current;
    const scroller = list?.closest<HTMLElement>(".settings-key-bar-body");
    if (!list || !scroller) return;
    let lifted: { handle: HTMLElement; pointer: number; from: number; to: number; y: number } | null = null;
    let frame = 0;

    const place = (): void => {
      if (!lifted) return;
      const rows = Array.from(list.children, (row, index) => {
        const box = row.getBoundingClientRect();
        return { id: String(index), top: box.top, bottom: box.bottom };
      });
      const over = rowAt(lifted.y, rows);
      if (over === null) return;
      const to = Number(over);
      if (to !== lifted.to) {
        lifted.to = to;
        setDrag({ from: lifted.from, to });
      }
    };
    const scroll = (): void => {
      if (!lifted) return;
      const box = scroller.getBoundingClientRect();
      scroller.scrollTop += edgeScrollStep(lifted.y, box.top, box.bottom);
      place();
      frame = window.requestAnimationFrame(scroll);
    };
    const finish = (save: boolean): void => {
      if (!lifted) return;
      const { handle, pointer, from, to } = lifted;
      lifted = null;
      window.cancelAnimationFrame(frame);
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      setDrag(null);
      if (save && from !== to) {
        const next = [...items];
        next.splice(to, 0, next.splice(from, 1)[0]!);
        update({ keyBarItems: next });
      }
    };
    const down = (event: PointerEvent): void => {
      const handle = (event.target as Element).closest<HTMLElement>(".key-bar-settings-handle");
      if (!handle || !event.isPrimary || event.button !== 0 || lifted) return;
      event.preventDefault();
      const from = Array.prototype.indexOf.call(list.children, handle.parentElement) as number;
      handle.setPointerCapture(event.pointerId);
      lifted = { handle, pointer: event.pointerId, from, to: from, y: event.clientY };
      setDrag({ from, to: from });
      frame = window.requestAnimationFrame(scroll);
    };
    const move = (event: PointerEvent): void => {
      if (!lifted || event.pointerId !== lifted.pointer) return;
      event.preventDefault();
      lifted.y = event.clientY;
      place();
    };
    const up = (event: PointerEvent): void => {
      if (!lifted || event.pointerId !== lifted.pointer) return;
      lifted.y = event.clientY;
      place();
      finish(true);
    };
    const cancel = (event: PointerEvent): void => {
      if (event.pointerId === lifted?.pointer) finish(false);
    };
    const escape = (event: KeyboardEvent): void => {
      if (!lifted || event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finish(false);
    };
    list.addEventListener("pointerdown", down);
    list.addEventListener("pointermove", move);
    list.addEventListener("pointerup", up);
    list.addEventListener("pointercancel", cancel);
    list.addEventListener("lostpointercapture", cancel);
    window.addEventListener("keydown", escape, true);
    return () => {
      finish(false);
      list.removeEventListener("pointerdown", down);
      list.removeEventListener("pointermove", move);
      list.removeEventListener("pointerup", up);
      list.removeEventListener("pointercancel", cancel);
      list.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("keydown", escape, true);
    };
  }, [items, update]);

  useEffect(() => {
    if (!available.includes(chosenKey)) setChosenKey(available[0] ?? "");
  }, [chosenKey, items]);

  const remove = (index: number): void => update({ keyBarItems: items.filter((_, at) => at !== index) });
  const move = (index: number, by: -1 | 1): void => {
    const target = index + by;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[index], next[target]] = [next[target]!, next[index]!];
    update({ keyBarItems: next });
  };
  const add = (item: KeyBarItem): void => {
    if (full || ids.has(keyBarItemId(item))) return;
    update({ keyBarItems: [...items, item] });
  };

  const base = comboKey === CHARACTER_KEY ? character : comboKey;
  const characterValid = comboKey !== CHARACTER_KEY || ([...character].length === 1 && keyBarInputSequence(character, false) !== null);
  const step: KeyBarStep = { key: base, modifiers: comboModifiers };
  const label = keyBarLabel(comboLabel);
  const combo: KeyBarItem = chain.length === 0 ? { type: "key", ...step, ...(label ? { label } : {}) } : { type: "steps", steps: [...chain, step], ...(label ? { label } : {}) };
  const comboExists = characterValid && ids.has(keyBarItemId(combo));
  const chainFull = chain.length + 1 >= KEY_BAR_STEPS_MAX;
  const addCombo = (): void => {
    add(combo);
    setChain([]);
    setComboLabel("");
  };
  const textLabelValue = keyBarLabel(textLabel);
  const textItem: KeyBarItem = { type: "text", text, enter: textEnter, ...(textLabelValue ? { label: textLabelValue } : {}) };
  const textValid = isKeyBarText(text);
  const textExists = textValid && ids.has(keyBarItemId(textItem));
  const addText = (): void => {
    add(textItem);
    setText("");
    setTextLabel("");
  };
  const thenKey = (): void => {
    setChain((current) => [...current, step]);
    setComboModifiers(NO_STICKY_MODIFIERS);
    setCharacter("");
  };

  return (
    <div className="key-bar-settings">
      <KeyBarToggles />
      <p className="settings-hint">{t("Choose the keys and their order under the terminal. Swipe the bar sideways to reach them all; the mic and the keyboard key stay at its right end.")}</p>
      <div className="key-bar-preview"><LayoutPreview items={items} floating={keyBarLayoutOf(items) === "lean"} /></div>
      <ol ref={listRef} className="key-bar-settings-list" aria-label={t("Key bar keys")}>
        {items.map((item, index) => {
          const name = item.type === "panel" ? panelName(item.panel) : keyBarItemLabel(item);
          return (
            <li className={`key-bar-settings-row${drag?.from === index ? " is-dragging" : ""}${drag?.to === index && drag.from !== index ? drag.from > index ? " drop-before" : " drop-after" : ""}`} key={keyBarItemId(item)}>
              <span className="key-bar-settings-handle" aria-hidden="true" title={t("Drag to reorder")}><GripVertical aria-hidden="true" /></span>
              <span className="key-bar-settings-cap" title={name}>{name}</span>
              <span className="key-bar-settings-kind">{item.type === "modifier" ? t("Held modifier") : item.type === "panel" ? t("Opens a panel") : item.type === "steps" ? t("Key sequence") : item.type === "text" ? item.enter ? t("Sends a line") : t("Types text") : item.modifiers ? t("Saved combination") : null}</span>
              <span className="key-bar-settings-actions">
                <button type="button" className="icon-button" disabled={index === 0} aria-label={t("Move {name} up", { name })} title={t("Move {name} up", { name })} onClick={() => move(index, -1)}><ChevronUp aria-hidden="true" /></button>
                <button type="button" className="icon-button" disabled={index === items.length - 1} aria-label={t("Move {name} down", { name })} title={t("Move {name} down", { name })} onClick={() => move(index, 1)}><ChevronDown aria-hidden="true" /></button>
                <button type="button" className="icon-button" aria-label={t("Remove {name}", { name })} title={t("Remove {name}", { name })} onClick={() => remove(index)}><X aria-hidden="true" /></button>
              </span>
            </li>
          );
        })}
      </ol>
      {items.length === 0 && <p className="settings-hint">{t("No keys selected.")}</p>}
      <div className="key-bar-settings-add">
        <label className="key-bar-settings-field">
          <span className="settings-label">{t("Add key")}</span>
          <select className="input" value={chosenKey} disabled={full || available.length === 0} onChange={(event) => setChosenKey(event.target.value)}>
            {available.length === 0 && <option value="">{t("All keys added")}</option>}
            {available.map((key) => <option value={key} key={key}>{keyBarItemLabel({ type: "key", key })}</option>)}
          </select>
        </label>
        <button type="button" className="btn" disabled={full || chosenKey === ""} onClick={() => add({ type: "key", key: chosenKey })}><Plus aria-hidden="true" />{t("Add key")}</button>
      </div>
      <div className="key-bar-settings-modifiers" role="group" aria-label={t("Held modifiers")}>
        <span className="settings-label key-bar-settings-modifier-label">{t("Held modifiers")}</span>
        {MODIFIERS.map((modifier) => {
          const item: KeyBarItem = { type: "modifier", modifier };
          const present = ids.has(keyBarItemId(item));
          return <button type="button" className="key-bar-settings-modifier" key={modifier} aria-pressed={present} disabled={full && !present} onClick={() => present ? update({ keyBarItems: items.filter((current) => keyBarItemId(current) !== keyBarItemId(item)) }) : add(item)}>{MODIFIER_CAPS[modifier]}</button>;
        })}
      </div>
      <div className="key-bar-settings-modifiers" role="group" aria-label={t("Panel keys")}>
        <span className="settings-label key-bar-settings-modifier-label">{t("Panel keys")}</span>
        {KEY_BAR_PANELS.map((panel) => {
          const item: KeyBarItem = { type: "panel", panel };
          const present = ids.has(keyBarItemId(item));
          return <button type="button" className="key-bar-settings-modifier" key={panel} aria-pressed={present} disabled={full && !present} onClick={() => present ? update({ keyBarItems: items.filter((current) => keyBarItemId(current) !== keyBarItemId(item)) }) : add(item)}>{panelName(panel)}</button>;
        })}
      </div>
      <div className="key-bar-settings-combo">
        <span className="settings-label">{t("Custom combination")}</span>
        <p className="settings-hint">{t("Saved combinations use only the selected modifiers. Other keys use held modifiers.")}</p>
        <div className="key-bar-settings-combo-key">
          <label className="key-bar-settings-field">
            <span className="settings-label">{t("Base key")}</span>
            <select className="input" value={comboKey} onChange={(event) => setComboKey(event.target.value)}>
              {comboKeys.map((key) => <option value={key} key={key}>{keyBarItemLabel({ type: "key", key })}</option>)}
              <option value={CHARACTER_KEY}>{t("Single character")}</option>
            </select>
          </label>
          {comboKey === CHARACTER_KEY && <label className="key-bar-settings-field">
            <span className="settings-label">{t("Character")}</span>
            <input className="input" value={character} maxLength={2} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => setCharacter(event.target.value)} />
          </label>}
          <label className="key-bar-settings-field">
            <span className="settings-label">{t("Key name (optional)")}</span>
            <input className="input" value={comboLabel} maxLength={KEY_BAR_LABEL_MAX} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => setComboLabel(event.target.value)} />
          </label>
        </div>
        <div className="key-bar-settings-modifiers" role="group" aria-label={t("Combination modifiers")}>
          {MODIFIERS.map((modifier) => <button type="button" className="key-bar-settings-modifier" key={modifier} aria-pressed={comboModifiers[modifier]} onClick={() => setComboModifiers((current) => ({ ...current, [modifier]: !current[modifier] }))}>{MODIFIER_CAPS[modifier]}</button>)}
        </div>
        <div className="key-bar-settings-combo-actions">
          <span className="key-bar-settings-preview" aria-live="polite">{characterValid ? keyBarItemLabel(combo) : t("Enter one character.")}</span>
          {chain.length > 0 && <button type="button" className="icon-button" aria-label={t("Start the sequence again")} title={t("Start the sequence again")} onClick={() => setChain([])}><X aria-hidden="true" /></button>}
          <button type="button" className="btn btn-ghost" disabled={chainFull || !characterValid || base === ""} onClick={thenKey}><Plus aria-hidden="true" />{t("Then another key")}</button>
          <button type="button" className="btn" disabled={full || !characterValid || base === "" || comboExists} onClick={addCombo}><Plus aria-hidden="true" />{t("Add combination")}</button>
        </div>
        {comboExists && <p className="settings-hint">{t("Already added")}</p>}
      </div>
      <div className="key-bar-settings-combo">
        <span className="settings-label">{t("Text key")}</span>
        <p className="settings-hint">{t("A key that types your text, such as a command you use often.")}</p>
        <div className="key-bar-settings-combo-key">
          <label className="key-bar-settings-field">
            <span className="settings-label">{t("Text to type")}</span>
            <input className="input" value={text} maxLength={KEY_BAR_TEXT_MAX} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => setText(event.target.value)} />
          </label>
          <label className="key-bar-settings-field">
            <span className="settings-label">{t("Key name (optional)")}</span>
            <input className="input" value={textLabel} maxLength={KEY_BAR_LABEL_MAX} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => setTextLabel(event.target.value)} />
          </label>
        </div>
        <div className="key-bar-settings-combo-actions">
          <Toggle label={t("Press Enter after it")} checked={textEnter} onChange={setTextEnter} />
          <span className="settings-label key-bar-settings-enter" aria-hidden="true">{t("Press Enter after it")}</span>
          <button type="button" className="btn" disabled={full || !textValid || textExists} onClick={addText}><Plus aria-hidden="true" />{t("Add text key")}</button>
        </div>
        {textExists && <p className="settings-hint">{t("Already added")}</p>}
      </div>
      <button type="button" className="btn btn-ghost key-bar-settings-restore" onClick={() => update({ keyBarItems: [...DEFAULT_KEY_BAR_ITEMS] })}>{t("Restore defaults")}</button>
    </div>
  );
}
