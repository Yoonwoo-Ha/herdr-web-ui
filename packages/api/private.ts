import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { basename, dirname } from "node:path";
import * as z from "zod/mini";

/** Writes a file that only its owner reads, whole or not at all, wherever the power goes: the one before stands until this one is on the disk. */
export function writePrivate(path: string, text: string | Buffer): void {
  const beside = `${path}.${process.pid}.tmp`;
  // what stands there is taken away and never written through: a link would hand it to somebody else
  rmSync(beside, { force: true });
  const file = openSync(beside, "wx", 0o600);
  try {
    try {
      for (let left = typeof text === "string" ? Buffer.from(text) : text; left.length;) left = left.subarray(writeSync(file, left));
      fsyncSync(file);
    } finally { closeSync(file); }
    renameSync(beside, path);
  } catch (error) {
    try { rmSync(beside, { force: true }); } catch { /* the next one takes it away */ }
    throw error;
  }
  try {
    const folder = openSync(dirname(path), "r");
    try { fsyncSync(folder); } finally { closeSync(folder); }
  } catch { /* Windows flushes no folder: the one before may be back then */ }
}

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? String(error);

/**
 * What this Ovis leaves for the next one, as JSON in a file. Whatever is in there, Ovis starts, and the log says what it does without. One that is no
 * JSON, as a power cut or a full disk leaves it, stays in its place until a new one is written, as each Ovis that starts before that has to know that
 * there was one: then it is put aside as `….bad`. One that is understood by nobody here is a newer Ovis's, which may be back and looks for it in its
 * place: it stays as it is, and nothing is written over it.
 */
export class Document<Schema extends z.ZodMiniType> {
  readonly #name: string;
  /** What is there is not to be written over. */
  #stays = false;
  /** What is there and is no JSON, and where it goes. */
  #damaged: { bytes: Buffer; aside: string } | null = null;
  /** What the log was told of what is in it, and whether it was told that nothing can be written there. */
  #said = "";
  #fails = false;

  /** `path` null keeps nothing. `lost`: what it is like without it, in a sentence. */
  constructor(private readonly path: string | null, private readonly schema: Schema, private readonly lost: string) { this.#name = basename(path ?? ""); }

  /** undefined where there is none yet, or none that can be read. */
  read(): z.infer<Schema> | undefined {
    if (this.path === null) return undefined;
    this.#stays = false;
    this.#damaged = null;
    let bytes: Buffer, value: unknown;
    try { bytes = readFileSync(this.path); } catch (error) {
      if (codeOf(error) === "ENOENT") return undefined;
      return this.#leaves(`cannot be read (${codeOf(error)})`);
    }
    const text = bytes.toString();
    try { value = JSON.parse(text); } catch {
      // of an empty one there is nothing to keep
      if (!/[^\s\0]/.test(text)) return this.#say("is empty");
      // the first one, which has the most in it, is kept for good, and of those after it the last
      const first = `${this.path}.bad`, aside = existsSync(first) ? `${this.path}.last.bad` : first;
      this.#damaged = { bytes, aside };
      return this.#say(`is damaged, and is kept as ${basename(aside)} once there is a new one`);
    }
    const { data, success } = this.schema.safeParse(value);
    return success ? data : this.#leaves("is of another version of Ovis, and stays as it is");
  }

  /** Throws where it cannot be written, or is not to be. */
  write(value: z.infer<Schema>): void {
    if (this.path === null) return;
    if (this.#stays) throw new Error(`${this.#name} stays as it is`);
    if (this.#damaged) writePrivate(this.#damaged.aside, this.#damaged.bytes);
    this.#damaged = null;
    writePrivate(this.path, JSON.stringify(value));
    this.#fails = false;
  }

  /** The same where nobody waits for it, and nothing is to fail with it: the log is told once until it can be written again. Whether it is written. */
  keep(value: z.infer<Schema>): boolean {
    try { this.write(value); return true; } catch (error) {
      if (!this.#stays && !this.#fails) console.warn(`${this.#name} cannot be written (${codeOf(error)}). ${this.lost}`);
      this.#fails = true;
      return false;
    }
  }

  /** So many of its parts are not understood, and whoever reads each by itself writes them back as they are. */
  misses(parts: number): void { if (parts > 0) this.#say(`has parts that only another version of Ovis understands (${parts}), and keeps them`); }

  #leaves(why: string): undefined { this.#stays = true; this.#say(why); }
  #say(what: string): undefined {
    if (what !== this.#said) console.warn(`${this.#name} ${what}. ${this.lost}`);
    this.#said = what;
  }
}
