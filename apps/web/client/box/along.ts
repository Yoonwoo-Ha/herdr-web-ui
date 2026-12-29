import type { KeyboardEvent } from "react";

const ROWS = "li > a, li > button[aria-expanded]";
/** The first row of a list of files, or none. */
export const firstRow = (list: HTMLElement): HTMLElement | null => list.querySelector<HTMLElement>(ROWS);
/** The keys of a tree, for the list of files: up and down, right into a folder and left out of it, and to its ends. */
export function along(event: KeyboardEvent<HTMLElement>): void {
  const row = (event.target as Element).closest<HTMLElement>(ROWS), { key } = event;
  if (!row || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(ROWS)], at = rows.indexOf(row), isOpen = row.getAttribute("aria-expanded");
  const page = Math.max(1, Math.floor(event.currentTarget.clientHeight / row.offsetHeight) - 1);
  const to = (at: number): HTMLElement => rows[Math.min(rows.length - 1, Math.max(0, at))]!;
  let next: HTMLElement | null | undefined;
  switch (key) {
    case "ArrowDown": next = to(at + 1); break;
    case "ArrowUp": next = to(at - 1); break;
    case "PageDown": next = to(at + page); break;
    case "PageUp": next = to(at - page); break;
    case "Home": next = to(0); break;
    case "End": next = to(rows.length - 1); break;
    // one that opens or shuts keeps the keyboard
    case "ArrowRight": next = isOpen === null ? null : isOpen === "false" ? row : row.parentElement!.contains(rows[at + 1] ?? null) ? rows[at + 1] : null; break;
    case "ArrowLeft": next = isOpen === "true" ? row : row.parentElement!.parentElement!.closest("li")?.querySelector<HTMLElement>(":scope > button"); break;
    case " ": if (isOpen !== null) return; next = row; break;
    default: return;
  }
  if (!next) return;
  event.preventDefault();
  if (next === row && ["ArrowRight", "ArrowLeft", " "].includes(key)) { if (!event.repeat) row.click(); } else next.focus();
}
