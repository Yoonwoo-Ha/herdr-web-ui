import { type Dirent, promises, type Stats } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { git } from "./changes.ts";

const KEPT_MS = 10_000, FRESH_MS = 1_000, FOLDERS = 8, MOST_ENDING = 30, MOST_DOCUMENTS = 1_000, /** So many are asked for their time at once, and no more once that took so long. */ AT_ONCE = 64, TIMES_MS = 1_500, MOST_LIST = 16 * 1024 * 1024, MOST_FILES = 100_000, GIT_MS = 3_000;
/** Where no Git tells which files are somebody's: so many, so deep and so long at most, of each folder so many at its turn, and nothing of these. */
const WALK = { files: 20_000, deep: 8, ms: 1_500, share: 100 }, SKIPPED = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "target", ".next", ".cache", "Library", ".ssh", ".aws", ".gnupg", ".claude", ".codex"]);

/** The files below a folder that somebody means by a few letters of their name. */
export class Named {
  /** `until`: nothing while it is still being made, which others who ask then wait for. */
  readonly #lists = new Map<string, { until: number | null; files: Promise<{ path: string; lower: string }[]> }>();

  /** The files whose time was asked for and is not told yet. A disk that hangs is asked for each of them once, however often somebody looks. */
  readonly #asked = new Map<string, Promise<Stats | "gone" | "unknown">>();

  /** `closed`: folders whose files are not told. */
  constructor(private readonly closed: readonly string[] = []) {}

  /** Something was made: what was listed before does not have it. */
  forget(): void { this.#lists.clear(); }

  /** `plain`: without what begins with a dot. */
  async find(folder: string, words: string, { most = 20, plain = false } = {}): Promise<string[]> {
    const query = fold(words.trim());
    if (!query) return [];
    const best: { path: string; score: number }[] = [];
    for (const { path, lower } of await this.#of(folder, false)) {
      const score = plain && /(?:^|\/)\./.test(path) ? -1 : scoreOf(lower, query);
      if (score < 0 || (best.length === most && score <= best[most - 1]!.score)) continue;
      const at = best.findIndex((other) => other.score < score);
      best.splice(at < 0 ? best.length : at, 0, { path, score });
      best.length = Math.min(best.length, most);
    }
    return best.map(({ path }) => path);
  }

  #stat(path: string): Promise<Stats | "gone" | "unknown"> {
    const before = this.#asked.get(path);
    if (before) return before;
    const asked = promises.stat(path).catch(({ code }: NodeJS.ErrnoException) => code === "ENOENT" || code === "ENOTDIR" ? "gone" as const : "unknown" as const).finally(() => { this.#asked.delete(path); });
    this.#asked.set(path, asked);
    return asked;
  }

  /** Those that are Markdown, the one that was written last first, each with its time, and whether there are more. Those that a slow disk told no time of come behind them, by their paths. */
  async documents(folder: string, plain: boolean): Promise<{ files: string[]; more: boolean; changed: number[] }> {
    const all = (await this.#of(folder, false)).filter(({ path, lower }) => /\.(?:md|markdown|mdx)$/.test(lower) && !(plain && /(?:^|\/)\./.test(path))).map(({ path }) => path);
    const timed: { path: string; at: number }[] = [], left = new Set(all);
    let next = 0, isOver = false, timer: ReturnType<typeof setTimeout> | undefined;
    const over = new Promise<undefined>((end) => { timer = setTimeout(() => { isOver = true; end(undefined); }, TIMES_MS); });
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      while (next < all.length && !isOver) {
        const path = all[next++]!, info = await Promise.race([this.#stat(join(folder, path)), over]);
        if (info === undefined) return;
        if (info === "unknown") continue;
        left.delete(path);
        // one that is gone since the list was made is none
        if (info !== "gone" && info.isFile()) timed.push({ path, at: Math.round(info.mtimeMs) });
      }
    }));
    clearTimeout(timer);
    timed.sort((one, other) => other.at - one.at || (one.path < other.path ? -1 : 1));
    const files = [...timed.map(({ path }) => path), ...[...left].sort()];
    return { files: files.slice(0, MOST_DOCUMENTS), more: files.length > MOST_DOCUMENTS, changed: timed.slice(0, MOST_DOCUMENTS).map(({ at }) => at) };
  }

  /**
   * The files whose path ends in `end`, as an agent writes it who leaves out the folders before it: whole names with the
   * same capitals. With a slash behind it, `chat/`, the folders. Also of what Git ignores, as something recorded, but for
   * SKIPPED and second worktrees.
   */
  async ending(folder: string, end: string): Promise<string[]> {
    const whole = `/${end.normalize("NFC")}`, lower = whole.toLowerCase(), files = await this.#of(folder, true), ends = (path: string): boolean => `/${path.normalize("NFC")}`.endsWith(whole);
    if (!end.endsWith("/")) return files.filter((file) => `/${file.lower}`.endsWith(lower) && ends(file.path)).map(({ path }) => path).slice(0, MOST_ENDING);
    const folders = new Set<string>();
    // of each file the folders it lies in, up to the first that is there already
    for (const { path } of files) for (let at = path.lastIndexOf("/"); at > 0 && !folders.has(path.slice(0, at + 1)); at = path.lastIndexOf("/", at - 1)) folders.add(path.slice(0, at + 1));
    return [...folders].filter(ends).sort().slice(0, MOST_ENDING);
  }

  /** `ignored`: with what Git ignores. This is made anew each time, as an agent names what it has only just made, but for all the names of one chat. */
  #of(folder: string, ignored: boolean): Promise<{ path: string; lower: string }[]> {
    const now = Date.now(), key = `${ignored} ${folder}`;
    for (const [old, { until }] of this.#lists) if (until !== null && until <= now) this.#lists.delete(old);
    const kept = this.#lists.get(key);
    if (kept) return kept.files;
    // `folder` is where its links lead to, and so are these
    const closed = Promise.all(this.closed.map((path) => promises.realpath(path).catch(() => path))).then((all) => all.map((path) => relative(folder, path)).filter((path) => path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)).map((path) => `${path.split(sep).join("/")}/`));
    const files = Promise.all([listed(folder, ignored), closed]).then(([all, closed]) => [...new Set(all.filter((path) => !path.endsWith("/") && !closed.some((name) => path.startsWith(name))).slice(0, MOST_FILES))].sort().map((path) => ({ path, lower: fold(path) })));
    const list = { until: null as number | null, files };
    this.#lists.set(key, list);
    files.then(() => { list.until = Date.now() + (ignored ? FRESH_MS : KEPT_MS); }, () => this.#lists.delete(key));
    for (const old of this.#lists.keys()) if (this.#lists.size > FOLDERS) this.#lists.delete(old);
    return files;
  }
}

/** A Mac tells the names of files with their letters taken apart. */
const fold = (text: string): string => text.normalize("NFC").toLowerCase();

/** Better the further to the front it stands, in the name before the folders, and in a short one; then those that have its letters in this order. */
function scoreOf(path: string, query: string): number {
  const name = path.slice(path.lastIndexOf("/") + 1), at = path.indexOf(query);
  if (at >= 0) return 1_000_000 - at + (name.includes(query) ? 30 : 0) - path.length / 10_000;
  return inOrder(name, query) ? 100_000 - name.length : inOrder(path, query) ? 10_000 - path.length : -1;
}
function inOrder(text: string, query: string): boolean {
  let at = -1;
  for (const letter of query) if ((at = text.indexOf(letter, at + 1)) < 0) return false;
  return true;
}

async function listed(folder: string, ignored: boolean): Promise<string[]> {
  const ask = (...which: string[]): Promise<string[] | null> => git(folder, ["ls-files", "-z", ...which], MOST_LIST).then((said) => said && said.text.split("\0").slice(0, -1), () => null);
  // on a disk that hangs Git never ends
  const [all, gone] = await Promise.race([Promise.all([ask("--cached", "--others", "--exclude-standard"), ask("--deleted")]), Bun.sleep(GIT_MS).then(() => [null, null])]);
  // of a folder that it ignores Git tells nothing
  if (!all?.length) return await walked(folder, true);
  const without = new Set(gone), own = all.filter((path) => !without.has(path));
  if (!ignored) return own;
  // Git writes the letters as one that a Mac's disk takes apart
  const known = new Set(own.map((path) => path.normalize("NFC")));
  return [...own, ...(await walked(folder, false)).filter((path) => !known.has(path.normalize("NFC")))];
}

/** The folders that are just being read: one on a disk that hangs is asked for once, and holds up one thread and not all of them. */
const reading = new Map<string, Promise<Dirent[]>>();
function entriesOf(folder: string): Promise<Dirent[]> {
  const before = reading.get(folder);
  if (before) return before;
  const read = promises.readdir(folder, { withFileTypes: true }).catch(() => []).finally(() => reading.delete(folder));
  reading.set(folder, read);
  return read;
}
/** A second worktree of a repository has all of its files once more. */
const isWorktree = async (folder: string, entries: readonly Dirent[]): Promise<boolean> =>
  entries.some((entry) => entry.name === ".git" && entry.isFile()) && (await promises.readFile(join(folder, ".git"), "utf8").catch(() => "")).includes("/worktrees/");

/** `worktrees`: also what is in second ones. */
async function walked(folder: string, worktrees: boolean): Promise<string[]> {
  const files: string[] = [], over = Date.now() + WALK.ms;
  // the nearer ones first, and what is left of one after its turn comes behind the others: they would have none beside thousands of files
  const turns: { below: string; deep: number; own?: { files: Dirent[]; folders: Dirent[] }; from?: number }[] = [{ below: "", deep: 0 }];
  async function walk(): Promise<void> {
    for (const turn of turns) {
      const { below, deep, from = 0 } = turn, left = WALK.files - files.length, to = from + WALK.share;
      if (left <= 0 || Date.now() > over) return;
      let { own } = turn;
      if (!own) {
        const entries = await entriesOf(join(folder, below));
        if (!worktrees && below && await isWorktree(join(folder, below), entries)) continue;
        own = { files: entries.filter((entry) => entry.isFile()), folders: deep + 1 < WALK.deep ? entries.filter((entry) => entry.isDirectory() && !SKIPPED.has(entry.name)) : [] };
      }
      files.push(...own.files.slice(from, Math.min(to, from + left)).map(({ name }) => below + name));
      turns.push(...own.folders.slice(from, to).map(({ name }) => ({ below: `${below}${name}/`, deep: deep + 1 })));
      if (Math.max(own.files.length, own.folders.length) > to) turns.push({ below, deep, own, from: to });
    }
  }
  await Promise.race([walk(), Bun.sleep(WALK.ms * 2)]);
  return [...files];
}
