/**
 * What a client and a PC say to each other of the old lines of a terminal, as v1.ts has the rest: only a terminal that is
 * open needs these, and what stands there comes with the first thing a page loads.
 */
import * as z from "zod/mini";

/**
 * POST /v1/panes/:pane/find: where the old lines of a terminal are kept by the runtime alone, it is asked for the next place
 * of a text in them, and brings that into view for everybody who looks. Without a capital in the text, capitals do not
 * count. A viewer that has the old lines itself (herdr-core) finds it there.
 *
 *   text      null: back to the newest line
 *   from      the place before, as it was told. null: from what shows
 *   columns   the width of the terminal, as its viewers were told
 */
export const Find = z.object({
  text: z.nullable(z.string().check(z.minLength(1), z.maxLength(1024))), to: z.enum(["up", "down"]), columns: z.coerce.number().check(z.int(), z.gte(1), z.lte(1_000)),
  from: z.nullable(z.object({ line: z.number(), index: z.number() })),
});
export type Find = z.infer<typeof Find>;
const cell = z.object({ row: z.number(), col: z.number() });
export const Found = z.object({
  total: z.number(),
  /** null where the text is nowhere. `number`: which one it is, from 1, the oldest. `start`, `end`: where its first and its last letter begin, in rows from the first one that shows. */
  at: z.nullable(z.object({ number: z.number(), line: z.number(), index: z.number(), start: cell, end: cell })),
  /** So many rows are further down. */
  behind: z.number(),
});
export type Found = z.infer<typeof Found>;

/**
 * POST /v1/panes/:pane/lines: where the old lines of a terminal are kept by the runtime alone, how many there are, and
 * what stands in them, for a mark that is longer than the screen. `by` has it show, for everybody who looks, what is so many
 * rows further down, or up with a minus. `read`: from this cell to that one, both included, in rows from the oldest.
 */
const place = z.object({ row: z.int().check(z.gte(0)), col: z.int().check(z.gte(0), z.lte(1_000)) });
export const Lines = z.object({ by: z.optional(z.int()), read: z.optional(z.object({ start: place, end: place })) });
export type Lines = z.infer<typeof Lines>;
/** What shows once that is done. `above`: so many rows are over the newest screen, and so many `behind` are further down than what shows. */
export const Lined = z.object({ behind: z.number(), above: z.number(), text: z.optional(z.string()) });
export type Lined = z.infer<typeof Lined>;
