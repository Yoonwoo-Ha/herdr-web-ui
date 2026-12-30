import { spyOn } from "bun:test";
import * as fs from "node:fs";
import { basename, dirname, join } from "node:path";

/** At which of its steps a write fails: as a new file is made, as it is written into, as that is to be on the disk for good, or as it takes the place of the one before. */
export type Refusal = "open" | "write" | "flush" | "rename";
const CODES: Readonly<Record<Refusal, string>> = { open: "EROFS", write: "ENOSPC", flush: "EIO", rename: "EACCES" };

/**
 * For tests: the disk that `folder` is on, as far as node:fs is asked for it. It refuses what it is told to, and it knows what the
 * power leaves of each file if it goes after any of the steps: a name leads to the new file at once, while what was written into
 * that and not flushed is lost, as XFS and ext4 may have it. Nothing is really flushed, which would take the time of a test.
 */
export class Disk implements Disposable {
  /** What it does not do now. */
  refuses: Refusal | null = null;
  /** So many bytes it takes at once. */
  takes = Infinity;
  /** By name, all that a file held after one of the steps. */
  readonly held = new Map<string, Set<string>>();
  /** What the power would have left after each step, by name. */
  readonly left: ReadonlyMap<string, string>[] = [];
  /** By inode, what of a file is there for good. One that was there before is so whole. */
  readonly #flushed = new Map<number, Buffer>();
  readonly #open = new Map<number, string>();
  readonly #spies: { mockRestore(): void }[];

  /** `watches`: whether `held` and `left` are kept. */
  constructor(private readonly folder: string, private readonly watches = false) {
    const { openSync, writeSync, writeFileSync, appendFileSync, renameSync } = fs, isHere = (path: unknown): path is string => typeof path === "string" && dirname(path) === folder;
    const spy = <Name extends "openSync" | "writeSync" | "writeFileSync" | "appendFileSync" | "fsyncSync" | "renameSync">(name: Name, act: (...given: never[]) => unknown): { mockRestore(): void } => spyOn(fs, name).mockImplementation(act as never);
    this.#look();
    this.#spies = [
      spy("openSync", (path: string, flags: fs.OpenMode = "r", mode?: fs.Mode) => {
        const writes = isHere(path) && flags !== "r" && flags !== fs.constants.O_RDONLY;
        if (writes) this.#asks("open");
        const file = openSync(path, flags, mode);
        this.#open.set(file, path);
        if (writes && /[wx]/.test(String(flags))) this.#lose(path);
        if (writes) this.#look(path);
        return file;
      }),
      spy("writeSync", (file: number, bytes: Buffer | string, ...rest: number[]) => {
        const path = this.#open.get(file);
        if (!isHere(path)) return writeSync(file, bytes as Buffer, ...rest);
        this.#asks("write");
        const done = typeof bytes === "string" ? writeSync(file, Buffer.from(bytes).subarray(0, this.takes)) : writeSync(file, bytes.subarray(0, this.takes), ...rest);
        this.#look(path);
        return done;
      }),
      spy("writeFileSync", (path: string, text: string, how?: fs.WriteFileOptions) => {
        if (!isHere(path)) return writeFileSync(path, text, how);
        this.#asks("open");
        // where there is no room it is empty by then
        if (this.refuses === "write") writeFileSync(path, "", how);
        this.#asks("write");
        writeFileSync(path, text, how);
        this.#lose(path);
        this.#look(path);
      }),
      spy("appendFileSync", (path: string, text: string, how?: fs.WriteFileOptions) => {
        if (!isHere(path)) return appendFileSync(path, text, how);
        this.#asks("open");
        this.#asks("write");
        const before = fs.existsSync(path) ? this.#left(path) : Buffer.alloc(0);
        appendFileSync(path, text, how);
        this.#flushed.set(fs.statSync(path).ino, before);
        this.#look(path);
      }),
      spy("fsyncSync", (file: number) => {
        const path = this.#open.get(file);
        if (!isHere(path)) return;
        this.#asks("flush");
        this.#flushed.set(fs.fstatSync(file).ino, fs.readFileSync(path));
        this.#look(path);
      }),
      spy("renameSync", (from: string, to: string) => {
        if (isHere(to)) this.#asks("rename");
        renameSync(from, to);
        if (isHere(to)) this.#look(to);
      }),
    ];
  }
  [Symbol.dispose](): void { for (const spy of this.#spies) spy.mockRestore(); }

  /** All that is in the folder now, by name. */
  files(): Map<string, string> { return new Map(this.#names().map((name) => [name, fs.readFileSync(join(this.folder, name), "utf8")])); }

  #asks(step: Refusal): void { if (this.refuses === step) throw Object.assign(new Error(`${CODES[step]}: a disk that refuses`), { code: CODES[step] }); }
  #lose(path: string): void { this.#flushed.set(fs.statSync(path).ino, Buffer.alloc(0)); }
  #left(path: string): Buffer { return this.#flushed.get(fs.statSync(path).ino) ?? fs.readFileSync(path); }
  #names(): string[] { return fs.readdirSync(this.folder, { withFileTypes: true }).flatMap((one) => one.isFile() ? [one.name] : []); }
  /** `changed`: the file that a step was about. The others are as they were. */
  #look(changed?: string): void {
    if (!this.watches) return;
    const before = this.left.at(-1);
    this.left.push(new Map(this.#names().map((name) => {
      const path = join(this.folder, name), known = path === changed ? undefined : before?.get(name);
      if (known !== undefined) return [name, known];
      this.held.set(name, (this.held.get(name) ?? new Set()).add(fs.readFileSync(path, "utf8")));
      return [name, this.#left(path).toString()];
    })));
  }
}

/** Whether a file of that name is a document, and not what is only on its way to be one or was put aside. */
export const isDocument = (path: string): boolean => /\.jsonl?$/.test(basename(path));
