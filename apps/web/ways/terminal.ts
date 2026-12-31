import { TerminalQuery, type TerminalWord, ViewerWord } from "../../../packages/wire/v1.ts";

/** A connection of somebody who looks at a scripted terminal. */
export interface Viewing { terminal: ScriptedTerminal; query: URLSearchParams }
interface Wire { data: Viewing; send(message: string | Uint8Array<ArrayBuffer>): unknown; close(code?: number): void; terminate(): void }

const bytes = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

/** One zstd stream over all that is printed on a connection, as the page unpacks it: its head with some empty blocks, and then blocks that say every byte as it is. */
const HEAD = Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd, 0, 0x38, ...new Uint8Array(12)), BLOCK = 1 << 17;
const packed = (all: Uint8Array): Uint8Array[] => Array.from({ length: Math.ceil(all.length / BLOCK) }, (_, i) => all.subarray(i * BLOCK, (i + 1) * BLOCK)).flatMap((part) => [Uint8Array.of(part.length << 3, part.length >> 5, part.length >> 13), part]);

/** The terminal of a scripted PC: it prints what a test tells it to, and keeps what was typed into it and which sizes were asked for. */
export class ScriptedTerminal {
  /** What it has printed: whoever comes gets all of it. */
  #printed = "";
  #viewers = new Map<string, { id: string; typed: number; wish: number }>();
  /** Who it has its size from. */
  #sizer = "";
  #elsewhere = false;
  /** With whether it is told what is printed as a zstd stream. */
  #wires = new Map<Wire, boolean>();
  /** How many connections it has had. */
  opened = 0;
  /** What was typed, all in one. Backspace and the like are in it too. */
  typed = "";
  onType?: (input: string) => void;
  /** The size it has, which somebody on a PC gave it. */
  grid = { columns: 100, rows: 30 };
  /** Another program holds it, and gives it its size. */
  theirs = false;
  /** The sizes somebody wanted, `own` where one gave it back, and `alone` where it is for the PC once somebody looks there. */
  readonly sizes: string[] = [];
  /** Who came last said that nobody is at its window, and not since then that somebody is. */
  behind = false;
  /** What it typed it does not say. */
  quiet = false;
  /** The background a program is told of. */
  back = "";
  /** How large a letter is, as a program is told. */
  cell = "";
  /** Somebody else looks at it too. */
  #company = false;
  /** What comes on a connection is lost before it is typed. */
  deaf = false;
  /** The connections are there, and nothing gets through either way. */
  dead = false;
  /** Whoever comes is known from then on, and what they are told is lost. */
  misses = false;
  /** Whoever comes is greeted, and the screen is on its way until `redraw`. */
  late = false;
  /** Why it cannot be opened, as the PC tells whoever comes before it ends the connection. */
  problem: string | null = null;
  /** Whoever comes may type, and not only look: what one sends who may not is counted. */
  types = true;
  /** herdr's on Windows. */
  console = false;
  refused = 0;

  print(text: string): void {
    this.#printed += text;
    if (!this.dead) for (const wire of this.#wires.keys()) this.#tell(wire, text);
  }

  #tell(wire: Wire, text: string, begins = false): void { wire.send(this.#wires.get(wire) ? Buffer.concat([...begins ? [HEAD] : [], ...packed(bytes(text))]) : bytes(text)); }

  #screen(wire: Wire, yours: boolean, begins = false): void {
    wire.send(JSON.stringify({ type: "screen", ...this.grid, yours, ...this.theirs && { theirs: true } } satisfies TerminalWord));
    this.#tell(wire, this.#printed, begins);
    wire.send(JSON.stringify({ type: "shown" } satisfies TerminalWord));
  }

  /** Somebody else comes, or leaves. */
  company(is: boolean): void {
    this.#company = is;
    for (const wire of this.#wires.keys()) wire.send(JSON.stringify({ type: "company", is } satisfies TerminalWord));
  }

  /** Every connection to it is lost. */
  cut(): void { for (const wire of [...this.#wires.keys()]) wire.terminate(); }

  /** Everybody gets the whole screen anew, as when somebody has changed its size. */
  redraw(): void {
    for (const wire of this.#wires.keys()) this.#screen(wire, false, this.late);
    this.late = false;
  }

  /** Somebody has given it another size: everybody gets the screen alone, as `paint` has it, and keeps the lines above. */
  turns(grid: { columns: number; rows: number }, paint: string, kept = true): void {
    this.grid = grid;
    for (const wire of this.#wires.keys()) {
      wire.send(JSON.stringify({ type: "screen", ...grid, yours: false, ...kept && { kept: true } } satisfies TerminalWord));
      this.#tell(wire, paint);
      wire.send(JSON.stringify({ type: "shown" } satisfies TerminalWord));
    }
  }

  /** Its program is over. */
  end(): void { for (const wire of this.#wires.keys()) this.#ends(wire, "exited"); }

  /** Another app has it now: nobody here does, until somebody takes it from there. */
  lose(): void {
    this.#elsewhere = true;
    for (const wire of [...this.#wires.keys()]) { this.#ends(wire, "taken"); wire.close(); }
  }
  #ends(wire: Wire, why: "exited" | "taken"): void { wire.send(JSON.stringify({ type: "end", why } satisfies TerminalWord)); }

  /** It knows nobody any more who was here, as after its Ovis has begun anew. */
  forget(): void { this.#viewers.clear(); }

  #wants(viewer: string, grid: { columns: number; rows: number } | null): void {
    this.sizes.push(grid ? `${grid.columns}x${grid.rows}` : "own");
    if (grid) this.grid = grid;
    this.#sizer = grid ? viewer : "";
  }

  open(wire: Wire): void {
    const { viewer, fit, columns, rows, wish, mark, packed, behind, take } = TerminalQuery.parse(Object.fromEntries(wire.data.query)), known = this.#viewers.get(viewer);
    const now = known ?? { id: crypto.randomUUID?.() ?? String(this.opened), typed: 0, wish };
    this.#viewers.set(viewer, now);
    if (known ? wish > now.wish : fit === "always") this.#wants(viewer, fit === "always" ? { columns, rows } : null);
    now.wish = wish;
    this.#wires.set(wire, packed !== undefined);
    this.behind = behind !== undefined;
    this.opened++;
    if (this.misses) return;
    if (this.#elsewhere && take === undefined) { this.#ends(wire, "taken"); return wire.close(); }
    this.#elsewhere = false;
    wire.send(JSON.stringify({ type: "here", mark: now.id, typed: mark === now.id ? now.typed : null, goes_on: false, types: this.types, ...packed && { packed: true }, ...this.console && { console: true } } satisfies TerminalWord));
    wire.send(JSON.stringify({ type: "company", is: this.#company } satisfies TerminalWord));
    if (this.problem !== null) { wire.send(JSON.stringify({ type: "problem", why: this.problem } satisfies TerminalWord)); return wire.close(1012); }
    if (!this.late) this.#screen(wire, !this.theirs && this.#sizer === viewer, true);
  }

  message(wire: Wire, message: string | Uint8Array): void {
    if (this.dead) return;
    const { viewer } = TerminalQuery.parse(Object.fromEntries(wire.data.query)), now = this.#viewers.get(viewer);
    if (!now) return;
    if (typeof message === "string") {
      const word = ViewerWord.parse(JSON.parse(message));
      if (word.type === "alone") {
        this.sizes.push("alone");
        now.wish = word.wish;
      }
      if (word.type === "size" || word.type === "own") {
        if (word.wish !== undefined || this.#sizer === viewer) this.#wants(viewer, word.type === "size" ? { columns: word.columns, rows: word.rows } : null);
        now.wish = word.wish ?? now.wish;
      }
      if (word.type === "front") this.behind = false;
      if (word.type === "looks") [this.back, this.cell] = [word.back, String(word.cell)];
      if (word.type === "there") wire.send(JSON.stringify({ type: "typed", bytes: now.typed } satisfies TerminalWord));
    } else if (!this.types) this.refused++;
    else if (!this.deaf) {
      now.typed += message.length;
      const input = new TextDecoder().decode(message);
      this.typed += input;
      this.onType?.(input);
      if (!this.quiet) wire.send(JSON.stringify({ type: "typed", bytes: now.typed } satisfies TerminalWord));
    }
  }

  close(wire: Wire): void { this.#wires.delete(wire); }
}
