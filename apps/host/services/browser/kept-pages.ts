/**
 * What is written down of the pages beside the panes (browser-control.ts), in `browser-pages.json`: where each was last and whose it
 * is, so that the next server can open it again once somebody looks (`BrowserControls.shows`). Nothing of what stood in one is there,
 * nor the key of an agent. Where several servers share the folder one alone has the file. What cannot be written is taken away: then
 * the next server opens nothing again, and an agent begins at the address of its panel, as in any page of its own. A page in an empty profile of its own, and one in the person's own Chrome, is never in it.
 */
import { chmodSync, copyFileSync, renameSync, rmSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { controlUrl, type ControlAgent } from "../../../../packages/protocol/browser-control.ts";
import { BROWSER_PANEL_ID } from "../../../../packages/protocol/browser-panel.ts";
import { isJsonObject } from "../../platform/http.ts";
import { holdForLife, OwnerGuardBusy } from "../../platform/owner-guard.ts";
import { damagedCopy, readStateDocument, writeStateDocument } from "../../platform/state-document.ts";

export const BROWSER_PAGES_FILE = "browser-pages.json";
const FILE_VERSION = 1;
/** One that only goes from address to address is written down so often at most. */
const MOVES_MS = 1_000;

export interface KeptPage {
  /** of its panel, or the one that it is to have */
  readonly id: string;
  /** where the page itself was last, whatever window stood in front of it */
  readonly url: string;
  /** that leads to a file, which it is not to save again: the page was empty */
  readonly file?: true | undefined;
  /** the pane that it was beside: without a terminal ID nobody could tell that one again */
  readonly agent: ControlAgent & { readonly terminal_id: string };
  /** the herdr that had that pane: another one may give its terminal ID to another pane */
  readonly lifetime?: string | undefined;
  readonly kind?: string | undefined;
  /** the conversation that alone goes on in it, unless a person had `opened` it */
  readonly conversation: string | null;
  /** a person had it, and no agent may see it or do anything there */
  readonly taken: boolean;
  /** else until when it is theirs at the latest, as they only used it */
  readonly until?: number | undefined;
  /** a person opened it, and no agent has driven it since */
  readonly opened: boolean;
  /** the panels name it */
  readonly listed: boolean;
  /** when a person chose it among those beside its pane, by a count; 0 where they did not */
  readonly chosen: number;
}

const text = (value: unknown): value is string => typeof value === "string" && value !== "";

function keptPage(value: unknown): KeptPage | null {
  if (!isJsonObject(value)) return null;
  const { id, agent, file, lifetime, kind, conversation, taken, until, opened, listed, chosen } = value, url = controlUrl(value["url"]);
  if (!text(id) || !BROWSER_PANEL_ID.test(id) || url === null || !isJsonObject(agent)) return null;
  const { tab_id, pane_id, terminal_id } = agent;
  if (!text(tab_id) || !text(pane_id) || !text(terminal_id) || (file !== undefined && file !== true) || (lifetime !== undefined && !text(lifetime)) || (kind !== undefined && !text(kind)) || (conversation !== null && !text(conversation))) return null;
  if ((until !== undefined && (typeof until !== "number" || !Number.isFinite(until))) || typeof taken !== "boolean" || typeof opened !== "boolean" || typeof listed !== "boolean" || typeof chosen !== "number" || !Number.isSafeInteger(chosen) || chosen < 0) return null;
  return { id, url, ...file && { file }, agent: { tab_id, pane_id, terminal_id }, ...lifetime !== undefined && { lifetime }, ...kind !== undefined && { kind }, conversation, taken, ...until !== undefined && { until }, opened, listed, chosen };
}
/** All but what may be written a moment later. */
const whose = (pages: readonly KeptPage[]): string => JSON.stringify(pages.map((page) => ({ ...page, url: "" })));

export class KeptPages {
  private readonly path: string;
  /** a newer Ovis's file, or one that cannot be read: it is never written */
  private readOnly = false;
  private damaged = false;
  /** the last one could not be written, which is said once */
  private failed = false;
  /** what the file holds, as far as this server knows, with the addresses and without */
  private written = "[]";
  private whose = "[]";
  private release: (() => void) | undefined;
  private late: ReturnType<typeof setTimeout> | undefined;

  constructor(stateDir: string, private readonly writes = writeStateDocument) { this.path = join(stateDir, BROWSER_PAGES_FILE); }

  load(): KeptPage[] {
    try { this.release = holdForLife(`${this.path}.lock`, "exclusive"); } catch (error) {
      this.readOnly = true;
      console.error(`No web page is opened again after a restart: ${error instanceof OwnerGuardBusy ? "another Ovis on the same state folder keeps them" : error instanceof Error ? error.message : String(error)}`);
      return [];
    }
    let read: ReturnType<typeof readStateDocument>;
    try { read = readStateDocument(this.path); } catch (error) {
      this.readOnly = true;
      console.error(`Cannot read ${this.path} (${(error as NodeJS.ErrnoException).code ?? "error"}); no web page is opened again, and none is written down`);
      return [];
    }
    if (read.kind === "missing") return [];
    const document = read.kind === "json" && isJsonObject(read.value) ? read.value : null, version = document?.["v"];
    if (typeof version === "number" && version > FILE_VERSION) {
      this.readOnly = true;
      console.error(`${this.path} was written by a newer Ovis; no web page is opened again, and that file is left as it is`);
      return [];
    }
    const rows = version === FILE_VERSION && Array.isArray(document?.["pages"]) ? document["pages"] as unknown[] : null, pages = new Map<string, KeptPage>();
    this.damaged = rows === null;
    for (const row of rows ?? []) {
      const page = keptPage(row);
      if (page === null || pages.has(page.id)) this.damaged = true;
      else pages.set(page.id, page);
    }
    if (this.damaged) console.error(`${this.path} is not a list of web pages; the next change keeps it as ${damagedCopy(this.path)}`);
    this.knows([...pages.values()]);
    return [...pages.values()];
  }

  private knows(pages: readonly KeptPage[]): void {
    this.written = JSON.stringify(pages);
    this.whose = whose(pages);
  }

  /** Writes down that these are all: at once, or where they have only gone elsewhere, a moment later with what `all` has by then. */
  save(all: () => readonly KeptPage[], now = false): void {
    if (this.readOnly) return;
    const pages = all();
    if (JSON.stringify(pages) === this.written) return;
    if (!now && whose(pages) === this.whose) {
      this.late ??= setTimeout(() => { this.late = undefined; this.save(all, true); }, MOVES_MS).unref();
      return;
    }
    this.waits();
    try {
      if (this.damaged) this.putsAside();
      this.writes(this.path, JSON.stringify({ v: FILE_VERSION, pages }), false);
      this.failed = false;
      this.knows(pages);
    } catch (error) {
      if (!this.failed) console.warn(`Could not save ${this.path}: ${error instanceof Error ? error.message : String(error)}`);
      this.failed = true;
      // what it says may be old: an agent could go on in a page that a person has taken since
      if (this.damaged) try { copyFileSync(this.path, damagedCopy(this.path)); } catch { /* whose a page is matters more than what nobody could read */ }
      try {
        this.takesAway();
        this.damaged = false;
        this.knows([]);
      } catch { /* the next change tries again */ }
    }
  }

  /** Before anything new is written, which may fail: what it says of whose a page is would be read again then. */
  private putsAside(): void {
    try {
      chmodSync(this.path, 0o600);
      renameSync(this.path, damagedCopy(this.path));
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    this.damaged = false;
  }

  private takesAway(): void {
    // in a folder that nothing can be taken out of it can be emptied
    try { rmSync(this.path, { force: true }); } catch { truncateSync(this.path); }
  }

  private waits(): void {
    clearTimeout(this.late);
    this.late = undefined;
  }

  stop(): void {
    this.waits();
    try { this.release?.(); } catch (error) { console.warn(error instanceof Error ? error.message : String(error)); }
    this.release = undefined;
  }
}
