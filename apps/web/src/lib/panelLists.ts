/**
 * The list that stands open in a pane's document panel (lib/docPanels.ts): its files, for now. A list is this window's
 * own and lives as long as it: what is open in one window opens nothing in another, a reload starts with it shut, and
 * the panel's stored record says nothing of it, so an older Ovis reads and writes that record as it did. It is kept by
 * the pane's terminal, so it goes with a pane herdr moved and never to another terminal that took its ID.
 */
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";

export type PanelList = "files";
type Owner = Pick<HerdrPane, "pane_id" | "terminal_id">;

export class PanelLists {
  private readonly open = new Map<string, PanelList>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = (): number => this.version;

  private key(machineId: string, pane: Owner): string {
    return paneStorageId(machineId, pane.terminal_id || pane.pane_id);
  }

  of(machineId: string, pane: Owner): PanelList | null {
    return this.open.get(this.key(machineId, pane)) ?? null;
  }

  show(machineId: string, pane: Owner, list: PanelList | null): void {
    const key = this.key(machineId, pane);
    if ((this.open.get(key) ?? null) === list) return;
    if (list === null) this.open.delete(key);
    else this.open.set(key, list);
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
  }
}

export const panelLists = new PanelLists();
