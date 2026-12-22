/**
 * A tree of files (lib/fileTree.ts) as one keyboard stop. The tree itself holds the focus and names the row the keys
 * are on (`aria-activedescendant`), so a row that scrolls out of the drawn part takes no focus with it. Only the rows
 * in view are drawn: a folder of a thousand files costs what a screen of them does.
 *
 * What follows a name is the caller's (`trailing`): a mark for a changed file, counts beside one in a list of changes.
 */
import { useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { ChevronRight } from "lucide-react";

import { FileGlyph } from "./FileGlyph.tsx";
import { cn } from "./ui/cn.ts";
import "./FileTree.css";
import { isEntry, treeStep, type TreeFileRow, type TreeFolderRow, type TreeRow } from "../lib/fileTree.ts";

export interface FileTreeProps {
  rows: readonly TreeRow[];
  label: string;
  busy?: boolean;
  /** the file in front beside the list */
  current: string | null;
  /** files that stand open, in front or not */
  held: ReadonlySet<string>;
  trailing?: ((row: TreeFileRow) => ReactNode) | undefined;
  /** the field a new entry is named in (`TreeNamingRow`) */
  naming?: ReactNode;
  onTurn: (row: TreeFolderRow) => void;
  /** `keyed`: pressed with a key, so the keyboard follows the file */
  onPress: (row: TreeFileRow, keyed: boolean) => void;
  /** the entry the keys are on, by its path; the file in front, or the first entry, until there is one */
  active: string | null;
  onActive: (row: TreeFolderRow | TreeFileRow) => void;
  treeRef?: RefObject<HTMLDivElement | null> | undefined;
}

const OVERSCAN = 8;
/** drawn before the list was measured */
const UNMEASURED = 60;
const top = (index: number): string => `calc(var(--file-tree-row-h) * ${index})`;

export function FileTree({ rows, label, busy = false, current, held, trailing, naming, onTurn, onPress, active: activeId, onActive, treeRef }: FileTreeProps) {
  const base = useId();
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [drawn, setDrawn] = useState({ from: 0, to: UNMEASURED });
  const hold = useCallback((node: HTMLDivElement | null): void => {
    setBox(node);
    if (treeRef) treeRef.current = node;
  }, [treeRef]);
  const count = useRef(rows.length);
  count.current = rows.length;
  const rowHeight = useCallback((): number => box === null || count.current === 0 ? 0 : (box.firstElementChild as HTMLElement).offsetHeight / count.current, [box]);
  const measure = useCallback((): void => {
    if (box === null) return;
    const height = rowHeight();
    const from = height === 0 ? 0 : Math.max(0, Math.floor(box.scrollTop / height) - OVERSCAN);
    const to = height === 0 ? UNMEASURED : Math.ceil((box.scrollTop + box.clientHeight) / height) + OVERSCAN;
    setDrawn((was) => was.from === from && was.to === to ? was : { from, to });
  }, [box, rowHeight]);
  useLayoutEffect(() => {
    if (box === null) return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [box, measure]);
  useLayoutEffect(measure, [measure, rows.length]);

  const chosen = rows.findIndex((row) => row.id === activeId && isEntry(row));
  const front = chosen >= 0 ? chosen : rows.findIndex((row) => row.id === current && isEntry(row));
  const active = front >= 0 ? front : rows.findIndex(isEntry);
  const reveal = (index: number): void => {
    const height = rowHeight();
    if (box === null || height === 0) return;
    const at = index * height;
    if (at < box.scrollTop) box.scrollTop = at;
    else if (at + height > box.scrollTop + box.clientHeight) box.scrollTop = at + height - box.clientHeight;
  };
  const goTo = (index: number): void => {
    const row = rows[index];
    if (!isEntry(row)) return;
    onActive(row);
    reveal(index);
  };
  const press = (row: TreeRow | undefined, keyed: boolean): void => {
    if (!isEntry(row)) return;
    onActive(row);
    if (row.kind === "folder") onTurn(row);
    else onPress(row, keyed);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!event.repeat) press(rows[active], true);
      return;
    }
    const height = rowHeight();
    const step = treeStep(rows, active, event.key, height === 0 ? 10 : Math.max(1, Math.floor(event.currentTarget.clientHeight / height) - 1));
    if (step === null) return;
    event.preventDefault();
    if (step === "turn") press(rows[active], true);
    else goTo(step);
  };

  const shown: number[] = [];
  rows.forEach((row, index) => { if ((index >= drawn.from && index < drawn.to) || index === active || row.kind === "naming") shown.push(index); });
  return (
    <div ref={hold} role="tree" aria-label={label} aria-busy={busy || undefined} tabIndex={0} aria-activedescendant={active >= 0 ? `${base}-${active}` : undefined}
      className="file-tree relative flex-auto min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain" onScroll={measure} onKeyDown={onKeyDown}>
      <div role="presentation" className="relative" style={{ height: top(rows.length) }}>
        {shown.map((index) => {
          const row = rows[index]!;
          const place = { top: top(index), "--depth": row.depth } as CSSProperties;
          if (row.kind === "naming") return <div key={row.id} role="presentation" className="file-tree-row is-naming" style={place}>{naming}</div>;
          if (row.kind === "note") return <div key={row.id} role="presentation" className={cn("file-tree-row is-note", row.tone === "error" && "is-error")} style={place}><span role={row.tone === "error" ? "alert" : undefined} className="file-tree-name" title={row.text}>{row.text}</span></div>;
          const folder = row.kind === "folder";
          return <div key={row.id} id={`${base}-${index}`} role="treeitem" aria-level={row.depth + 1} aria-posinset={row.at} aria-setsize={row.of} aria-expanded={folder ? row.open : undefined}
            aria-selected={!folder && row.id === current} data-path={row.id} title={row.name} style={place}
            className={cn("file-tree-row", folder && "is-folder", index === active && "is-active", !folder && row.id === current && "is-current", !folder && held.has(row.id) && "is-held")}
            onClick={() => press(row, false)}>
            {folder && <ChevronRight aria-hidden="true" className={cn("file-tree-turn", row.open && "is-open")} />}
            <FileGlyph name={row.name} kind={folder ? "directory" : "file"} className="file-tree-glyph" />
            <span className="file-tree-name">{row.name}</span>
            {row.kind === "file" && trailing?.(row)}
          </div>;
        })}
      </div>
    </div>
  );
}
