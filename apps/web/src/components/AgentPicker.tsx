import { forwardRef, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ChevronDown, Plus, Terminal } from "lucide-react";

import type { AgentKind } from "../../../../packages/protocol/protocol.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { nativeModalOver } from "../lib/useFocusTrap.ts";
import { AgentMark } from "./AgentMark.tsx";
import { cn } from "./ui/cn.ts";
import { menuItemClasses, menuSurfaceClasses } from "./ui/menuClasses.ts";

const SHELL_LABEL = "Shell";

const LAST_AGENT_KEY = "ovis:new-session-agent";

export function rememberedAgent(): string {
  try {
    return window.localStorage.getItem(LAST_AGENT_KEY) ?? "";
  } catch {
    return "";
  }
}

export function rememberAgent(kind: string): void {
  try {
    window.localStorage.setItem(LAST_AGENT_KEY, kind);
  } catch {
    /* private mode: the choice simply is not remembered */
  }
}

export interface AgentPickerProps {
  agents: AgentKind[];
  value: string;
  shell?: boolean;
  disabled?: boolean;
  labelledBy: string;
  hints?: Readonly<Record<string, string>>;
  addAgent?: { label: string; onSelect: () => void } | undefined;
  onChange: (kind: string) => void;
}

function OptionMark({ kind }: { kind: string }) {
  return kind ? <AgentMark agent={kind} size={16} /> : <span className="agent-picker-shell inline-flex flex-none"><Terminal className="h-[var(--icon-size-md)] w-[var(--icon-size-md)] text-text-dim" aria-hidden="true" /></span>;
}

/**
 * A select whose rows carry each agent's mark: a native <option> cannot hold an icon.
 */
export const AgentPicker = forwardRef<HTMLButtonElement, AgentPickerProps>(function AgentPicker({ agents, value, shell = true, disabled, labelledBy, hints = {}, addAgent, onChange }, ref) {
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  usePhoneSheetBack(() => setOpen(false), open);
  const [place, setPlace] = useState<CSSProperties>({});
  // where the anchor stood when the list was placed
  const placedAt = useRef<{ top: number; left: number } | null>(null);
  const options: AgentKind[] = shell ? [{ kind: "", label: SHELL_LABEL }, ...agents] : agents;
  const selectedIndex = Math.max(0, options.findIndex((option) => option.kind === value));
  const selected = options[selectedIndex]!;
  const addIndex = addAgent ? options.length : null;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onMove = (event: Event): void => {
      if (event.type === "resize") { setOpen(false); return; }
      // Only an ancestor's scroll can move the anchor; text inputs scroll too. The browser reports a scroll a frame
      // late, so one from before the list opened (the tap's own scroll of the dialog) can arrive after it: only a
      // scroll that moved the anchor from where the list was placed closes it.
      const root = rootRef.current;
      const target = event.target as Node | null;
      if (root === null || typeof target?.contains !== "function" || !target.contains(root)) return;
      const rect = root.getBoundingClientRect();
      const at = placedAt.current;
      if (at === null || Math.abs(rect.top - at.top) > 0.5 || Math.abs(rect.left - at.left) > 0.5) setOpen(false);
    };
    // The open list takes Escape wherever the focus is in its own dialog (Safari leaves it off a
    // button a click opened): it closes the list, not the dialog, which leaves this Escape to the
    // list.
    const onEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      const root = rootRef.current;
      if (!root || nativeModalOver(root)) return;
      const surface = root.closest<HTMLElement>("[role='dialog'], dialog") ?? root;
      const active = document.activeElement;
      if (active && active !== document.body && !surface.contains(active)) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("keydown", onEscape, true);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      document.removeEventListener("keydown", onEscape, true);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  }, [open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (!open) return;
    const option = document.getElementById(`${listId}-${active}`);
    const menu = option?.parentElement;
    if (!option || !menu) return;
    // Scroll only the list; moving its modal would close the anchored picker.
    const optionBounds = option.getBoundingClientRect();
    const menuBounds = menu.getBoundingClientRect();
    if (optionBounds.top < menuBounds.top) menu.scrollTop -= menuBounds.top - optionBounds.top;
    else if (optionBounds.bottom > menuBounds.bottom) menu.scrollTop += optionBounds.bottom - menuBounds.bottom;
  }, [open, active, listId]);

  const show = (): void => {
    const rect = rootRef.current!.getBoundingClientRect();
    placedAt.current = { top: rect.top, left: rect.left };
    const below = window.innerHeight - rect.bottom - 16;
    const up = below < 160 && rect.top > below;
    const room = up ? rect.top - 16 : below;
    setPlace({
      left: rect.left,
      width: rect.width,
      maxHeight: Math.min(320, room),
      ...(up ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
    });
    setActive(selectedIndex);
    setOpen(true);
  };

  const choose = (index: number): void => {
    setOpen(false);
    if (index === addIndex) addAgent!.onSelect();
    // the Add row can go while the list is open (the device turned into a watching one): its index is then no row
    else if (options[index] !== undefined) onChange(options[index].kind);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const last = addIndex ?? options.length - 1;
    if (!open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        show();
      }
      return;
    }
    if (event.key === "Tab") {
      // a select-only combobox takes the row it is on as focus moves on, as a native select does;
      // leaving the Add row opens nothing
      if (active === addIndex) setOpen(false);
      else choose(active);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(last, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActive(event.key === "Home" ? 0 : last);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(active);
    }
  };

  return (
    <div className="agent-picker relative [&_.agent-mark]:inline-flex [&_.agent-mark]:flex-none" ref={rootRef}>
      <button
        ref={ref}
        type="button"
        className="select agent-picker-trigger flex w-full cursor-pointer items-center gap-2 text-left disabled:cursor-default disabled:opacity-60"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-labelledby={labelledBy}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
      >
        <OptionMark kind={selected.kind} />
        <span className="agent-picker-label min-w-0 flex-auto truncate">{selected.label}</span>
        <ChevronDown className="agent-picker-chevron h-[var(--icon-size-md)] w-[var(--icon-size-md)] flex-none text-text-dim" aria-hidden="true" />
      </button>
      {open && (
        <div id={listId} className={menuSurfaceClasses("agent-picker-menu fixed z-[var(--z-popover)] overscroll-contain", { overflow: "y-auto" })} role="listbox" aria-labelledby={labelledBy} style={place}>
          {options.map((option, index) => (
            <div
              id={`${listId}-${index}`}
              key={option.kind || "shell"}
              className={menuItemClasses(
                cn(
                  "shrink-0 aria-selected:[&_.menu-item-main]:font-[var(--fw-selected)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]",
                  index === active ? "bg-hover text-text-strong" : "bg-transparent text-text",
                ),
                { bg: "custom", color: "custom", selected: false },
              )}
              role="option"
              aria-selected={index === selectedIndex}
              aria-label={option.kind !== "" && hints[option.kind] !== undefined ? `${option.label}: ${hints[option.kind]}` : undefined}
              data-active={index === active || undefined}
              onPointerEnter={() => setActive(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
            >
              <OptionMark kind={option.kind} />
              <span className="menu-item-main">{option.label}</span>
              {option.kind !== "" && hints[option.kind] !== undefined && <span className="menu-item-hint">{hints[option.kind]}</span>}
            </div>
          ))}
          {addAgent && addIndex !== null && (
            <>
              <div role="separator" className="mx-[var(--space-2)] my-[var(--space-1)] h-[var(--hairline)] shrink-0 border-t border-border-hairline" />
              <div
                id={`${listId}-${addIndex}`}
                className={menuItemClasses(
                  cn(
                    "agent-picker-add shrink-0 [@media(pointer:coarse)]:min-h-[var(--touch-target)]",
                    active === addIndex ? "bg-hover text-text-strong" : "bg-transparent text-text-dim",
                  ),
                  { bg: "custom", color: "custom", selected: false },
                )}
                role="option"
                aria-selected={false}
                data-active={active === addIndex || undefined}
                onPointerEnter={() => setActive(addIndex)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(addIndex)}
              >
                <span className="agent-picker-shell inline-flex flex-none"><Plus className="h-[var(--icon-size-md)] w-[var(--icon-size-md)] text-text-dim" aria-hidden="true" /></span>
                <span className="menu-item-main">{addAgent.label}</span>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
});
