import { readFile, stat } from "node:fs/promises";
import type { Asked, Records } from "../agents/agent.ts";
import { legible } from "../agents/legible.ts";
import { asksWithin } from "../agents/work.ts";
import { asksIn } from "../wire/asks.ts";
import type { Detail, Entry, Task } from "../wire/v1.ts";
import { askedOf, changeOf, holds, isOdd, namedOf, wholeOf } from "./belongs.ts";

/** What the record says of the call that a dialog asks for. */
export type Whole = { /** Which one that is. */ call?: string } & ({ /** What that was given. */ text: string; /** Its one piece of text. */ only?: string | undefined; /** It has a sign that nobody sees. */ odd?: boolean; /** The file of a plan is another one since. */ changed?: boolean; isAll?: undefined }
  | { /** null: one of those that it may be is odd. */ text?: null; /** None of those that it may be changes another file than the dialog shows. */ isAll?: boolean });
/** What the dialog shows of it. */
export type Shows = Partial<Pick<Asked, "plan" | "called" | "cut" | "alone" | "elsewhere">>;

/**
 * What the record says of the call that a dialog asks for, which shows `part` of it, for one that is cut, or names what is `called` as it may show less, or one file `alone`, or where anything in the
 * call may be odd. null where nothing says for certain which call that is, or it may be one that no record has.
 * `tasks`: what goes on beside the answers of that conversation, `far` back too. `areQuiet`: its helpers ask nobody.
 */
export async function wholeIn({ records, record }: { records: Records; record: string }, part: string, { plan, called, cut: isCut, alone, elsewhere }: Shows, tasks: (far: boolean) => Promise<Task[]>, areQuiet = false): Promise<Whole | null> {
  if (elsewhere) return null;
  const calls = await opensIn(records, record);
  if (plan) {
    const plans = await Promise.all(calls.flatMap(({ given: { plan, planFilePath } }) => typeof plan === "string" ? [planIn(planFilePath).then((now) => ({ said: plan, text: now ?? plan }))] : []));
    const [one, ...others] = plans.filter(({ said, text }) => holds(said, part) || holds(text, part));
    return one && others.every(({ text }) => text === one.text) ? { text: one.text, changed: one.text.trim() !== one.said.trim() } : null;
  }
  // a helper asks in the same terminal, and has a record of its own
  const family = called !== undefined && areQuiet ? [] : await records.family?.(record);
  let isElsewhere = false;
  for (const one of family ?? []) calls.push(...await opensIn(records, one));
  if (!family) for (const { id, state, kind } of await tasks(isCut || alone !== undefined)) {
    if (state !== "runs" || (kind !== "helper" && kind !== "workflow")) continue;
    const own = await records.helper?.(record, id);
    if (own) calls.push(...await opensIn(records, own)); else isElsewhere = true;
  }
  const its = calls.filter(({ name }) => called?.tool === undefined || name === called.tool), programs = calls.filter(({ name, given }) => asksWithin(name, given) === "program"), oddIn = ({ given }: (typeof calls)[number], isCode = false): boolean => Object.values(given).some((value) => isOdd(typeof value === "string" ? value : JSON.stringify(value) ?? "", isCode || typeof value !== "string"));
  // a program that asks to run itself calls nothing yet
  isElsewhere ||= programs.some(({ name }) => name !== called?.tool) || (!family && calls.some(({ name, given }) => asksWithin(name, given) === "helper"));
  // the only call that changes this file is the one. Where one of several changes others too, nobody knows
  const changes = alone ? calls.flatMap((call) => { const is = changeOf(call, alone, part); return is ? [{ call, ...is }] : []; }) : [], isMore = changes.some(({ isMore }) => isMore), isThere = !isElsewhere && changes.some(({ isThere }) => isThere), isAll = isThere && !isMore;
  const texts = called ? [] : its.map(({ given }) => givenOf(given)), one = isElsewhere ? undefined : isThere && changes.length === 1 ? changes[0]!.call : isMore ? undefined : called ? namedOf(its, part, isCut === true) : its[texts.indexOf(askedOf(texts, part) ?? "\0")];
  if (!one) return its.some((call) => oddIn(call)) || programs.some((call) => oddIn(call, true)) ? { text: null } : isAll ? { isAll } : null;
  if (isAll && !isCut && !oddIn(one)) return { isAll, call: one.id };
  const words = Object.entries(one.given).flatMap(([key, value]) => key === "description" || typeof value === "number" || typeof value === "boolean" ? [] : [value]), [only] = words;
  // each by itself: a carriage return at the end of one is no part of a line break
  return { text: givenOf(Object.fromEntries(Object.entries(one.given).map(([key, value]) => [key, typeof value === "string" ? legible(value) : value]))), odd: oddIn(one), call: one.id, ...words.length === 1 && typeof only === "string" && { only } };
}

/** The words of a question, with its answers, as the call that asks it has them, where a dialog shows only a part of these; null where nobody can tell which question it is. */
export async function wordingIn({ records, record }: { records: Records; record: string }, shown: Asked): Promise<Pick<Asked, "text" | "options"> | null> {
  const asks = (await opensIn(records, record)).flatMap(({ given }) => asksIn(given)), [one, ...others] = new Map(asks.flatMap((one) => wholeOf(shown, one) ?? []).map((one) => [JSON.stringify(one), one])).values();
  return others.length === 0 ? one ?? null : null;
}

/** A plan's file, which somebody may have changed since: what stands there a yes goes to, also where the dialog still draws the plan of before. */
async function planIn(path: unknown): Promise<string | null> {
  const file = typeof path === "string" && path.endsWith(".md") ? await stat(path).catch(() => null) : null;
  return file?.isFile() && file.size < 1_000_000 ? readFile(path as string, "utf8") : null;
}

/** The calls of a record that wait for an answer. One that a message follows was given up, unless nothing was called since: then the message came on the way. */
async function opensIn(records: Records, record: string): Promise<{ id: string; name: string; given: Detail["given"] }[]> {
  const { entries } = (await records.read(record))!, open = (all: readonly Entry[]) => all.flatMap((entry) => entry.type === "tool" && entry.ok === null ? [entry] : []), since = open(entries.slice(entries.findLastIndex(({ type }) => type === "user") + 1));
  return await Promise.all((since.length > 0 ? since : open(entries)).map(async ({ id, name }) => ({ id: `${record} ${id}`, name, given: (await records.detail(record, id))?.given ?? {} })));
}

/** Everything a tool was given, its texts as they are and not as JSON has them. */
const givenOf = (input: Detail["given"]): string => Object.entries(input).map(([key, value]) =>
  typeof value !== "string" ? `${key}: ${JSON.stringify(value, null, 1)}` : value.includes("\n") ? `${key}:\n${value}` : `${key}: ${value}`).join("\n");
