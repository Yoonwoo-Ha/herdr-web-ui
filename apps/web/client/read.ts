import type { Pane } from "../../../packages/wire/v1.ts";
import { keep, keptUnder, onKept, STORE_MS } from "./kept.ts";
import { within } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { needs, ownOf, paneOf } from "./pcs.ts";
import { soon } from "./soon.ts";
import { fetch, isElsewhere } from "./way.ts";

/** A PC that took a mark says so at once; one that did not is told again after a while. */
const PATIENCE_MS = 10_000;
const AGAIN_MS = 3_000, LONGEST_MS = 60_000;

/** The finished panes somebody has looked at on this device, as `address|pane`, each with the time it had finished, until their PC calls them read on every device. */
export class ReadMarks {
  /** The marks their PC was told of, or is being told. One that is told no more is out, which ends its telling. */
  #told = new Map<string, { since: number | null }>();
  #changed = new Set<() => void>();
  private constructor(private all: ReadonlyMap<string, number | null>) {
    // one key for each mark, so that two tabs do not undo each other's
    onKept((key) => { if (key.startsWith("read:")) void this.#refresh(); });
  }
  static async open(): Promise<ReadMarks> {
    const all = marks(), here = await soon(all, STORE_MS, "store"), read = new ReadMarks(here ?? new Map());
    if (!here) void all.then(() => read.#refresh());
    return read;
  }

  readonly panes = (): ReadonlyMap<string, number | null> => this.all;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  add(key: string, pane: Pane): void {
    const since = pane.since ?? null;
    if (this.all.get(key) === since) return;
    this.#set(new Map(this.all).set(key, since));
    void keep(`read:${key}`, since);
  }

  /** Forgets the marks of panes that are no longer finished, or no longer there, and tells the PCs that answer of the others. */
  follow(pcs: readonly PcView[]): void {
    const over = [...this.all.keys()].filter((key) => {
      const at = key.indexOf("|"), pc = pcs.find(({ address }) => address === key.slice(0, at));
      // the PC the page came from names the others: only while it speaks is one that is missing gone
      return (pc ?? ownOf(pcs))?.connection === "live" && !(!pc && isElsewhere(key.slice(0, at))) && !(pc && isRead(this.all, key, paneOf(pc, key.slice(at + 1))));
    });
    for (const [key, since] of this.all) {
      // once it is back it is told afresh, and at once. From a device that only watches it takes nothing
      if (!pcs.some(({ address, connection, watch }) => connection === "live" && !watch && key.startsWith(`${address}|`))) this.#told.delete(key);
      else if (!over.includes(key)) void this.#tell(key, since);
    }
    if (over.length === 0) return;
    this.#set(new Map([...this.all].filter(([key]) => !over.includes(key))));
    for (const key of over) void keep(`read:${key}`, undefined);
  }

  async #tell(key: string, since: number | null): Promise<void> {
    if (this.#told.get(key)?.since === since) return;
    const mark = { since }, at = key.indexOf("|");
    this.#told.set(key, mark);
    for (let wait = AGAIN_MS; this.#told.get(key) === mark; wait = Math.min(wait * 2, LONGEST_MS)) {
      // a refusal stays one: this device may only look
      if (await fetch(`${key.slice(0, at)}/v1/panes/${encodeURIComponent(key.slice(at + 1))}/seen`, { method: "POST", body: JSON.stringify({ since }), signal: within(PATIENCE_MS) }).then(({ status }) => status < 500, () => false)) return;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  async #refresh(): Promise<void> {
    const before = this.all, all = await marks();
    // a mark made here meanwhile is not in what was read
    if (this.all === before) this.#set(all); else await this.#refresh();
  }

  #set(all: ReadonlyMap<string, number | null>): void {
    this.all = all;
    // also those that another tab has forgotten
    for (const key of this.#told.keys()) if (!all.has(key)) this.#told.delete(key);
    for (const changed of this.#changed) changed();
  }
}

const marks = (): Promise<Map<string, number | null>> => keptUnder("read:");
/** Whether `pane` is finished, and was looked at since. */
export const isRead = (marks: ReadonlyMap<string, number | null>, key: string, pane: Pane | undefined): boolean => pane?.status === "done" && marks.get(key) === (pane.since ?? null);
/** How it stands for whoever looks here: finished and looked at is as good as at rest, and one that asks needs somebody though it goes on. */
export const standOf = (marks: ReadonlyMap<string, number | null>, key: string, pane: Pane): Pane["status"] => needs(pane) ? "blocked" : isRead(marks, key, pane) ? "idle" : pane.status;
