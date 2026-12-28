import { lstatSync, readFileSync } from "node:fs";
import * as z from "zod/mini";
import { COLLIE, CollieAbout as About, type NewCollie } from "../protocol/v1.ts";
import { writePrivate } from "./private.ts";

/** `made`: its folders may be missing yet. `away`: it was put away, and its program may still run; `gone`: that has ended. `request`: what it was made for, which makes no second one. */
const Row = z.extend(About, { id: z.string().check(z.regex(/^collie-[0-9a-f]{8}$/)), at: z.number(), state: z.enum(["made", "there", "away", "gone"]), request: z.string() });
export type Row = z.infer<typeof Row>;
const Kept = z.object({ first: z.optional(About), others: z.array(Row).check(z.refine((rows) => new Set(rows.map(({ id }) => id)).size === rows.length)) });

/** Which Collies there are beside the first one, and what each is called; of the first one only what somebody has said of it. A list that cannot be read is left as it is, and nothing is written over it. */
export class CollieList {
  #known: z.infer<typeof Kept> = { others: [] };
  /** Whether it could be read. */
  readonly isWhole: boolean = true;

  constructor(private readonly path: string) {
    if (!lstatSync(path, { throwIfNoEntry: false })) return;
    try { this.#known = Kept.parse(JSON.parse(readFileSync(path, "utf8"))); } catch (error) {
      this.isWhole = false;
      console.error(`Only the first Collie is here: ${path} cannot be read (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  get others(): readonly Row[] { return this.#known.others; }
  /** What somebody has said of this one; undefined for the first one until then. */
  about(id: string): About | undefined { return id === COLLIE ? this.#known.first : this.#known.others.find((row) => row.id === id); }

  /** Each throws where it cannot be written down, and then all is as it was. */
  add({ name, about, face, agent, request }: NewCollie, isFree: (id: string) => boolean): Row {
    const known = this.#known.others.find((row) => row.request === request);
    if (known) return known;
    let id: string;
    do id = `${COLLIE}-${crypto.randomUUID().slice(0, 8)}`; while (this.about(id) || !isFree(id));
    const row: Row = { name, about, face, ...agent !== undefined && { agent }, request, id, at: Date.now(), state: "made" };
    this.#write({ ...this.#known, others: [...this.#known.others, row] });
    return row;
  }
  /** Answers what takes just this back again. */
  change(id: string, about: About): () => void {
    const before = this.about(id);
    if (id === COLLIE) {
      this.#write({ ...this.#known, first: { ...this.#known.first, ...about } });
      return () => { this.#write({ ...this.#known, first: before }); };
    }
    this.#put(id, about);
    return () => { this.#put(id, { name: before!.name, about: before!.about, face: before!.face, agent: before!.agent }); };
  }
  turn(id: string, state: Row["state"]): void { this.#put(id, { state }); }
  /** One whose folders could not be made. */
  drop(id: string): void { this.#write({ ...this.#known, others: this.#known.others.filter((row) => row.id !== id) }); }

  #put(id: string, more: Partial<Row>): void {
    if (!this.about(id)) throw new Error(`There is no ${id}`);
    this.#write({ ...this.#known, others: this.#known.others.map((row) => row.id === id ? { ...row, ...more } : row) });
  }
  #write(known: z.infer<typeof Kept>): void {
    if (!this.isWhole) throw new Error("The list of the Collies cannot be read, so nothing is written over it");
    writePrivate(this.path, JSON.stringify(known));
    this.#known = known;
  }
}
