import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import type { Failure } from "../../../../packages/wire/v1.ts";

/** An answer may name a hundred files. */
const AT_ONCE = 4;

/** Whether a press on a name would find something, by the PC's answer to it: also several files that end so. Undefined where that does not tell. */
export const isFound = (status: number, { code, files }: Partial<Failure["error"]>): boolean | undefined =>
  status < 300 || status === 416 || (status === 404 && code === "not_found" ? files !== undefined && files.length > 0 : undefined);

/**
 * Which of the names that stand in a chat without a folder are the name of nothing: `docs.rs` is a site and `utils.py` may
 * only be talked about, which nobody can tell by their looks. One is taken for a file until its PC says that there is none.
 */
export class Names {
  readonly #files = new Set<string>();
  readonly #none = new Set<string>();
  /** In this turn, and those that wait for that. */
  #asked = new Set<string>();
  readonly #next: string[] = [];
  readonly #heard = new Set<() => void>();
  #turn = 0;
  #open = 0;

  constructor(private readonly ask: (name: string) => Promise<boolean | undefined>) {}

  readonly subscribe = (heard: () => void): (() => void) => { this.#heard.add(heard); return () => { this.#heard.delete(heard); }; };
  isNone(name: string): boolean { return this.#none.has(name); }

  /** Somebody sees it in this `turn` of the agent, which may have written since what was not there before. */
  look(name: string, turn: number): void {
    if (turn !== this.#turn) { this.#turn = turn; this.#asked = new Set(this.#next); }
    this.#wish(name);
    this.#go();
  }
  #wish(name: string): void { if (!this.#files.has(name) && !this.#asked.has(name)) { this.#asked.add(name); this.#next.push(name); } }
  #go(): void { while (this.#open < AT_ONCE && this.#next.length > 0) void this.#learn(this.#next.shift()!, this.#turn); }
  async #learn(name: string, turn: number): Promise<void> {
    this.#open += 1;
    const found = await this.ask(name).catch(() => undefined);
    this.#open -= 1;
    if (found) { this.#files.add(name); this.#none.delete(name); }
    // in another turn it may be there by now
    else if (turn !== this.#turn) this.#wish(name);
    else if (found === false) this.#none.add(name);
    else this.#asked.delete(name);
    for (const heard of this.#heard) heard();
    this.#go();
  }
}

/** Those of the chat around, and the turn its agent is in, null while nobody can ask; without it no name is asked for. */
export const ChatNames = createContext<{ names: Names; turn: number | null } | null>(null);
const nothing = (): (() => void) => () => {};
/** Whether this is the name of no file, as far as anybody knows. One in a folder is told by that; `null`: nobody asks. */
export function useNone(name: string | null): boolean {
  const { names, turn = null } = useContext(ChatNames) ?? {}, asks = name !== null && !/[\\/]/.test(name);
  useEffect(() => { if (asks && turn !== null) names?.look(name, turn); }, [names, name, asks, turn]);
  return useSyncExternalStore(names?.subscribe ?? nothing, () => asks && names?.isNone(name) === true);
}
