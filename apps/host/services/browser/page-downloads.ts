/**
 * What the pages of a browser save. Chrome would ask some of it on the screen of the PC, where nobody sees it, and says nothing
 * of the rest. So it puts each file under a name of its own into the folder that the PC has for downloads, and there that gets the
 * name it came with, or one beside it where that is taken. A page begins only so many between two things that somebody does
 * there, and none may be larger than so much. Nothing opens a file, and nothing runs one.
 */
import { createReadStream, readFileSync } from "node:fs";
import { link, open, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, parse, sep } from "node:path";
import { nameFor } from "../../../../packages/api/upload.ts";
import type { Chrome } from "./page-frames.ts";
import type { PageNote } from "./page-notes.ts";

/** A page that saves files, for as long as it is open. */
export interface Saves {
  /** the profile of its own that it is on, if it has one */
  readonly context: string | undefined;
  /** It begins one more, and is told how many that are since somebody did something there. */
  begins(): number;
  notes(note: Omit<PageNote, "id">): void;
}

const MOST_BYTES = 2 * 1024 ** 3, MOST_FILES = 10;
/** So long nothing may come of one, for which the browser stays though its page is closed. */
const STILL_MS = 2 * 60_000;

/** The PC's own folder for downloads: a desktop on Linux may have another name for it, in the language of whoever has the PC. */
export function downloadsFolder(home = homedir()): string {
  let said = "";
  try { said = readFileSync(join(process.env["XDG_CONFIG_HOME"] || join(home, ".config"), "user-dirs.dirs"), "utf8"); } catch { /* it has the usual one */ }
  const [, its, path = "Downloads"] = /^XDG_DOWNLOAD_DIR="(\$HOME)?(\/[^"]*)"/m.exec(said) ?? [undefined, "$HOME"];
  return its ? join(home, path) : path;
}

/** A folder as somebody at the PC writes it. */
export const written = (path: string, home = homedir()): string => process.platform !== "win32" && path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;

const isThere = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "EEXIST";
/** Has the file `own` under that name alone. It fails where there is a file of that name, and never takes its place. */
async function named(own: string, path: string): Promise<void> {
  // both names are its own for a moment
  if (!await link(own, path).then(() => true, (error: unknown) => { if (isThere(error)) throw error; return false; })) {
    // a disk without that, as an exFAT one, gets a copy. By the time that this is there, or fails, somebody else may have a file of that name
    const copy = await open(path, "wx"), isCopy = async (): Promise<boolean> => (await stat(path)).ino === (await copy.stat()).ino;
    try {
      await copy.writeFile(createReadStream(own));
      if (!await isCopy()) throw new Error("The copy has lost its name");
    } catch (error) {
      if (await isCopy()) await rm(path);
      throw error;
    } finally { await copy.close(); }
  }
  await rm(own, { force: true }).catch(() => undefined);
}

interface Coming { readonly name: string; readonly page: Saves | undefined; readonly over: () => void; still?: ReturnType<typeof setTimeout>; stopped?: true }

export class Downloads {
  private readonly coming = new Map<string, Coming>();

  constructor(private readonly chrome: Chrome, private readonly folder: string, /** has the browser stay until what it returns is called */ private readonly holds: () => () => void) {
    chrome.on("Browser.downloadProgress", ({ guid, state, receivedBytes, totalBytes }) => {
      const id = guid as string, one = this.coming.get(id);
      if (!one) return;
      if (state !== "inProgress") void this.ends(id, one, state === "completed");
      else if (Math.max(receivedBytes as number, totalBytes as number) > MOST_BYTES) this.stops(id, one, { kind: "large", most: MOST_BYTES });
      else this.waits(id, one);
    });
  }

  /** Has the browser save them here, or a profile of its own in it. */
  async takes(browserContextId?: string): Promise<void> {
    await this.chrome.call("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: this.folder, eventsEnabled: true, ...(browserContextId !== undefined && { browserContextId }) });
  }

  /** Chrome tells of one twice: first as the page's or as that of a frame in it, and then as the browser's. */
  begins({ guid, suggestedFilename }: Record<string, unknown>, page: Saves | undefined): void {
    const id = guid as string;
    if (this.coming.has(id)) return;
    const one: Coming = { name: nameFor(suggestedFilename as string), page, over: this.holds() };
    this.coming.set(id, one);
    // nobody would be told of it
    if (!page) return this.stops(id, one, { kind: "unsaved" });
    if (page.begins() > MOST_FILES) return this.stops(id, one, { kind: "many", most: MOST_FILES });
    page.notes({ kind: "saving", name: one.name });
    this.waits(id, one);
  }

  /** Whether one of that page's is on its way. */
  saves(page: Saves): boolean { return [...this.coming.values()].some((one) => one.page === page); }

  /** The browser is gone, and with it what was on its way. */
  drops(): void { for (const [id, one] of [...this.coming]) void this.ends(id, one, false); }

  private waits(id: string, one: Coming): void {
    clearTimeout(one.still);
    one.still = setTimeout(() => this.stops(id, one, { kind: "unsaved" }), STILL_MS).unref();
  }

  private stops(guid: string, one: Coming, why: Pick<PageNote, "kind" | "most">): void {
    const { name, page, still, stopped } = one;
    if (stopped) return;
    one.stopped = true;
    clearTimeout(still);
    page?.notes({ ...why, name });
    // Chrome tells of its end before it answers, and of none that is gone with its profile
    void this.chrome.call("Browser.cancelDownload", { guid, ...(page?.context !== undefined && { browserContextId: page.context }) }).catch(() => undefined).then(() => this.ends(guid, one, false));
  }

  private async ends(id: string, { name, page, over, still, stopped }: Coming, whole: boolean): Promise<void> {
    if (!this.coming.delete(id)) return;
    clearTimeout(still);
    const own = join(this.folder, id);
    if (whole && !stopped) {
      // where it cannot have its name it keeps the one it has
      page?.notes({ kind: "saved", name: await this.names(own, name).catch(() => id), folder: written(this.folder) });
    } else {
      // a small one may be there before it is stopped, and on a full disk Chrome leaves what it has of one
      for (const left of [own, `${own}.crdownload`]) await rm(left, { force: true }).catch(() => undefined);
      if (!stopped) page?.notes({ kind: "unsaved", name });
    }
    over();
  }

  /** Gives it that name, or one with a number where there is such a file. */
  private async names(own: string, name: string): Promise<string> {
    const { name: before, ext } = parse(name);
    for (let n = 0; ; n++) {
      const its = `${before}${n ? ` (${n})` : ""}${ext}`;
      try {
        await named(own, join(this.folder, its));
        return its;
      } catch (error) { if (!isThere(error)) throw error; }
    }
  }
}
