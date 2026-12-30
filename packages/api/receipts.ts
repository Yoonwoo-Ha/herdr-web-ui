import { appendFileSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import type { Receipt } from "../wire/v1.ts";
import { writePrivate } from "./private.ts";

type Without<Kind, Key extends string> = Kind extends unknown ? Omit<Kind, Key> : never;
/** What became of a request. */
export type Result = Without<Receipt, "request">;

/** About a month of a busy PC: a phone may ask again after days in a drawer. */
const KEPT = 10_000;
const BEGINS = '{"request":';

/**
 * What became of each answer and message, by its request, so that one tap types once however often it is sent. A request
 * is written down before anything is typed for it, and again with its result. One without a result was cut off when Ovis
 * ended: nobody knows whether it was typed, and it is not typed again.
 */
export class Receipts {
  #known = new Map<string, Promise<Receipt>>();
  #lines = 0;
  /** What ends a line that a crash or a full disk cut, before the next is written. */
  #end = "";
  #read = false;

  /** `file` null keeps them only while this runs. */
  constructor(private readonly file: string | null) {}

  /** Reads what was kept, once. */
  #open(): void {
    if (this.#read) return;
    let text = "";
    if (this.file) try { text = readFileSync(this.file, "utf8"); } catch (error) {
      // only one that is not there yet knows of no request
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    this.#read = true;
    if (text && !text.endsWith("\n")) this.#end = "\n";
    const lines = text.split("\n").filter(Boolean);
    let lost = 0;
    for (const line of lines) {
      try {
        const receipt = JSON.parse(line) as Receipt | { request: string };
        if (typeof receipt.request !== "string") throw new Error("It is of no request");
        this.#keep(receipt.request, Promise.resolve("result" in receipt ? receipt : { ...receipt, result: "unclear" }));
      } catch {
        // one that was cut begins as any does, and nothing is lost with it: nothing was typed for it yet, or it stands there as begun
        if (!line.startsWith(BEGINS.slice(0, line.length))) lost += 1;
      }
    }
    if (lost > 0) console.warn(`${basename(this.file!)} cannot be read in ${lost} of its lines. What a device sends once more may be typed twice.`);
    this.#lines = lines.length;
  }

  /** What became of `request` when it came first, or what `act` makes of it now. */
  async once(request: string, act: () => Promise<Result>): Promise<Receipt> {
    try { this.#open(); } catch { return this.#known.get(request) ?? { request, result: "refused", why: "failed" }; }
    const known = this.#known.get(request);
    if (known) return known;
    const receipt = this.#act(request, act);
    this.#keep(request, receipt);
    return receipt;
  }

  /** What became of `request` without `once`. It is so also where it cannot be written down, as long as this runs. */
  tell(request: string, result: Result): void {
    const receipt = { request, ...result } as Receipt;
    try { this.#open(); } catch { /* nor can it be written */ }
    if (this.#known.has(request)) return;
    this.#keep(request, Promise.resolve(receipt));
    try { this.#write(receipt); } catch { /* as said */ }
  }

  async #act(request: string, act: () => Promise<Result>): Promise<Receipt> {
    // what cannot be written down is not typed: it could be typed again after a restart
    try { this.#write({ request }); } catch { return { request, result: "refused", why: "failed" }; }
    const receipt = { request, ...await act() } as Receipt;
    try { this.#write(receipt); } catch { /* it stands there as begun, and that is `unclear` */ }
    return receipt;
  }

  #keep(request: string, receipt: Promise<Receipt>): void {
    this.#known.delete(request);
    this.#known.set(request, receipt);
    if (this.#known.size > KEPT) this.#known.delete(this.#known.keys().next().value!);
  }

  #write(line: Receipt | { request: string }): void {
    if (!this.file) return;
    const end = this.#end;
    this.#end = "\n";
    appendFileSync(this.file, `${end}${JSON.stringify(line)}\n`, { mode: 0o600 });
    this.#end = "";
    if (++this.#lines <= 4 * KEPT) return;
    try {
      const kept = readFileSync(this.file, "utf8").split("\n").slice(-2 * KEPT);
      writePrivate(this.file, kept.join("\n"));
      this.#lines = kept.length;
    } catch { /* it stays long until the next line */ }
  }
}
