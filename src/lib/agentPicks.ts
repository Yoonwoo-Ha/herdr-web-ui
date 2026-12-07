/**
 * The Agents list's picked rows (Cmd/Ctrl-click and Shift-click, #5545) for the Close pane shortcut: while the list
 * holds a pick it asks to close those agents instead of the open pane. The list registers what asks; one list draws
 * at a time (MachineSidebar.tsx), and a list that unmounts takes its own away.
 * Not an `actionsRef` from App as PaneCanvas has: App's closePane is null with no pane open, and the list sits under MachineSidebar.
 */
let asker: (() => boolean) | null = null;

export function registerPickedClose(ask: () => boolean): () => void {
  asker = ask;
  return () => { if (asker === ask) asker = null; };
}

/** true when the list had agents picked and asked to close them; the shortcut then leaves the open pane alone */
export function closePickedAgents(): boolean {
  return asker?.() ?? false;
}
