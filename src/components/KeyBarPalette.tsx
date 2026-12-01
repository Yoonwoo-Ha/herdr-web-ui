import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ClipboardPaste, History, Move, Paperclip, Plus, TextCursorInput, TextQuote, X, type LucideIcon } from "lucide-react";

import { keyBarItemId, keyBarItemLabel, type KeyBarControl, type KeyBarItem, type KeyBarPanel } from "../lib/keyBar.ts";
import { KEY_PALETTE_BASIC, KEY_PALETTE_FUNCTION } from "../lib/keyBarEdit.ts";
import { useT } from "../lib/i18n.ts";
import { ARROWS, KEY_SPOKEN_NAMES } from "./KeyBar.tsx";
import { KeyBarNewKey } from "./KeyBarNewKey.tsx";

export const PANEL_ICON: Record<KeyBarPanel, LucideIcon> = { arrows: Move, replies: TextQuote, history: History };
/** the glyphs KeyBar draws on a touch screen's own buttons */
export const CONTROL_ICON: Record<KeyBarControl, LucideIcon> = { direct: TextCursorInput, paste: ClipboardPaste, attach: Paperclip };
const ARROW_ICON: Record<string, LucideIcon> = { ArrowUp: ChevronUp, ArrowDown: ChevronDown, ArrowLeft: ChevronLeft, ArrowRight: ChevronRight };

/** a key's name as it is spoken: a panel by what it opens, a button by what it does, a plain key as the bar names it */
export function keyBarKeyName(item: KeyBarItem, t: ReturnType<typeof useT>): string {
  if (item.type === "panel") return item.panel === "arrows" ? t("Arrow pad") : item.panel === "replies" ? t("Quick replies") : t("History");
  if (item.type === "control") return item.control === "direct" ? t("Input line") : item.control === "paste" ? t("Paste") : t("Attach files");
  if (item.type !== "key" || item.modifiers !== undefined || item.label !== undefined) return keyBarItemLabel(item);
  const spoken = ARROWS.find((arrow) => arrow.key === item.key)?.label ?? KEY_SPOKEN_NAMES.find((named) => named.key === item.key)?.label;
  return spoken === undefined ? keyBarItemLabel(item) : t(spoken);
}

function KeyFace({ item, name }: { item: KeyBarItem; name: string }) {
  if (item.type === "panel" || item.type === "control") {
    const Icon = item.type === "panel" ? PANEL_ICON[item.panel] : CONTROL_ICON[item.control];
    return <><Icon aria-hidden="true" /><span className="key-bar-editor-chip-name">{name}</span></>;
  }
  const Arrow = item.type === "key" && item.modifiers === undefined && item.label === undefined ? ARROW_ICON[item.key] : undefined;
  return Arrow ? <Arrow aria-hidden="true" /> : <span className="key-label">{keyBarItemLabel(item)}</span>;
}

interface KeyBarPaletteProps {
  onBar: ReadonlySet<string>;
  mine: readonly KeyBarItem[];
  full: boolean;
  /** the key a drag is carrying, drawn faint where it was picked up */
  carried: string | null;
  onToggle: (item: KeyBarItem) => void;
  onForget: (id: string) => void;
  /** a key made in the New key form: false when the bar could not take it */
  onCreate: (item: KeyBarItem) => boolean;
  /** false once My keys is full: New key then makes none and says so through `onCreateRefused`; a form already open keeps what was typed */
  canCreate: boolean;
  onCreateRefused: () => void;
  children?: ReactNode;
}

/** The keys a bar can take, in three groups; each is a toggle for a tap and a handle for a drag (`data-palette-key`). */
export function KeyBarPalette({ onBar, mine, full, carried, onToggle, onForget, onCreate, canCreate, onCreateRefused, children }: KeyBarPaletteProps) {
  const t = useT();
  const [formOpen, setFormOpen] = useState(false);
  const chip = (item: KeyBarItem) => {
    const id = keyBarItemId(item);
    const name = keyBarKeyName(item, t);
    const used = onBar.has(id);
    return <button type="button" key={id} className={`key key-bar-editor-chip${carried === id ? " is-lifted" : ""}`} data-palette-key={id} aria-pressed={used} aria-label={name} aria-disabled={!used && full ? true : undefined} title={name} onClick={() => onToggle(item)}>
      <KeyFace item={item} name={name} />
    </button>;
  };
  const group = (heading: string, keys: ReactNode) => (
    <section className="key-bar-editor-group">
      <h3 className="key-bar-editor-heading">{heading}</h3>
      <div className="key-bar-editor-chips" role="group" aria-label={heading}>{keys}</div>
    </section>
  );
  return (
    <div className="key-bar-editor-palette">
      {group(t("Basic keys"), KEY_PALETTE_BASIC.map(chip))}
      {group(t("Function keys"), KEY_PALETTE_FUNCTION.map(chip))}
      {group(t("My keys"), <>
        {mine.map((item) => {
          const forget = t("Delete the key {name}", { name: keyBarKeyName(item, t) });
          return <span className="key-bar-editor-own" key={keyBarItemId(item)}>
            {chip(item)}
            <button type="button" className="key-bar-editor-forget" aria-label={forget} title={forget} onClick={() => onForget(keyBarItemId(item))}><X aria-hidden="true" /></button>
          </span>;
        })}
        <button type="button" className="key key-bar-editor-new" aria-expanded={formOpen} aria-disabled={!canCreate && !formOpen ? true : undefined} onClick={() => { if (canCreate || formOpen) setFormOpen((open) => !open); else onCreateRefused(); }}><Plus aria-hidden="true" />{t("New key")}</button>
      </>)}
      {formOpen && <KeyBarNewKey taken={new Set([...onBar, ...mine.map(keyBarItemId)])} onAdd={(item) => {
        if (!canCreate) onCreateRefused();
        else if (onCreate(item)) setFormOpen(false);
      }} />}
      {children}
    </div>
  );
}
