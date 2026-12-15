import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ClipboardPaste, CornerDownLeft, History, Move, Paperclip, Plus, TextCursorInput, TextQuote, X, type LucideIcon } from "lucide-react";

import { keyBarItemId, keyBarItemLabel, type KeyBarControl, type KeyBarItem, type KeyBarPanel } from "../lib/keyBar.ts";
import { KEY_PALETTE_BASIC, KEY_PALETTE_FUNCTION } from "../lib/keyBarEdit.ts";
import { useT } from "../lib/i18n.ts";
import { ARROWS, KEY_SPOKEN_NAMES } from "./KeyBar.tsx";
import { KeyBarNewKey } from "./KeyBarNewKey.tsx";

export const PANEL_ICON: Record<KeyBarPanel, LucideIcon> = { arrows: Move, replies: TextQuote, history: History };
/** the glyphs KeyBar draws on a touch screen's own buttons */
export const CONTROL_ICON: Record<KeyBarControl, LucideIcon> = { direct: TextCursorInput, paste: ClipboardPaste, attach: Paperclip, send: CornerDownLeft };
const ARROW_ICON: Record<string, LucideIcon> = { ArrowUp: ChevronUp, ArrowDown: ChevronDown, ArrowLeft: ChevronLeft, ArrowRight: ChevronRight };

/** a key's name as it is spoken: a panel by what it opens, a button by what it does, a plain key as the bar names it */
export function keyBarKeyName(item: KeyBarItem, t: ReturnType<typeof useT>): string {
  if (item.type === "panel") return item.panel === "arrows" ? t("Arrow pad") : item.panel === "replies" ? t("Quick replies") : t("History");
  if (item.type === "control") return item.control === "direct" ? t("Input line") : item.control === "paste" ? t("Paste") : item.control === "attach" ? t("Attach files") : t("Send");
  if (item.type !== "key" || item.modifiers !== undefined || item.label !== undefined) return keyBarItemLabel(item);
  const spoken = ARROWS.find((arrow) => arrow.key === item.key)?.label ?? KEY_SPOKEN_NAMES.find((named) => named.key === item.key)?.label;
  return spoken === undefined ? keyBarItemLabel(item) : t(spoken);
}

function KeyFace({ item, name }: { item: KeyBarItem; name: string }) {
  if (item.type === "panel" || item.type === "control") {
    const Icon = item.type === "panel" ? PANEL_ICON[item.panel] : CONTROL_ICON[item.control];
    return <><Icon aria-hidden="true" /><span className="key-bar-editor-chip-name font-ui">{name}</span></>;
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
  const chip = (item: KeyBarItem, own = false) => {
    const id = keyBarItemId(item);
    const name = keyBarKeyName(item, t);
    const used = onBar.has(id);
    return <button type="button" key={id} className={`key key-bar-editor-chip${carried === id ? " is-lifted opacity-35" : ""}${own ? " rounded-e-none" : ""} gap-1 px-2 bg-panel cursor-grab aria-pressed:border-transparent aria-pressed:bg-accent-tint aria-pressed:text-text-strong aria-disabled:text-text-dim aria-disabled:cursor-default not-aria-pressed:not-aria-disabled:hover:bg-hover`} data-palette-key={id} aria-pressed={used} aria-label={name} aria-disabled={!used && full ? true : undefined} title={name} onClick={() => onToggle(item)}>
      <KeyFace item={item} name={name} />
    </button>;
  };
  const group = (heading: string, keys: ReactNode) => (
    <section className="key-bar-editor-group flex flex-col gap-2">
      <h3 className="key-bar-editor-heading m-0 text-text-dim text-xs font-medium">{heading}</h3>
      <div className="key-bar-editor-chips flex flex-wrap gap-2" role="group" aria-label={heading}>{keys}</div>
    </section>
  );
  return (
    <div className="key-bar-editor-palette flex flex-auto flex-col gap-4 min-h-0 py-4 [@media(max-height:480px)]:py-2 px-5 overflow-y-auto overscroll-contain [&>*]:flex-none">
      {group(t("Basic keys"), KEY_PALETTE_BASIC.map((item) => chip(item)))}
      {group(t("Function keys"), KEY_PALETTE_FUNCTION.map((item) => chip(item)))}
      {group(t("My keys"), <>
        {mine.map((item) => {
          const forget = t("Delete the key {name}", { name: keyBarKeyName(item, t) });
          return <span className="key-bar-editor-own inline-flex" key={keyBarItemId(item)}>
            {chip(item, true)}
            <button type="button" className="key-bar-editor-forget relative inline-flex items-center justify-center w-[var(--control-h)] h-[var(--key-h)] p-0 bg-panel border border-border border-s-0 rounded-e-sm text-text-dim cursor-pointer touch-manipulation before:content-[''] before:absolute before:inset-x-0 before:inset-y-[calc((var(--key-h)-var(--touch-target))/2-var(--hairline))] hover:bg-hover hover:text-text-strong [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]" aria-label={forget} title={forget} onClick={() => onForget(keyBarItemId(item))}><X aria-hidden="true" /></button>
          </span>;
        })}
        <button type="button" className="key key-bar-editor-new gap-1 px-2 bg-panel font-ui border-dashed text-text-dim cursor-pointer aria-expanded:text-text-strong hover:bg-hover" aria-expanded={formOpen} aria-disabled={!canCreate && !formOpen ? true : undefined} onClick={() => { if (canCreate || formOpen) setFormOpen((open) => !open); else onCreateRefused(); }}><Plus aria-hidden="true" />{t("New key")}</button>
      </>)}
      {formOpen && <KeyBarNewKey taken={new Set([...onBar, ...mine.map(keyBarItemId)])} onAdd={(item) => {
        if (!canCreate) onCreateRefused();
        else if (onCreate(item)) setFormOpen(false);
      }} />}
      {children}
    </div>
  );
}
