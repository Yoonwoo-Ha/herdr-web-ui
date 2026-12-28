import { looksLikeKey } from "../../packages/terminal/index.ts";
import type { Pc } from "../protocol/v1.ts";
import { commentsIn, withComments } from "./chat/comments.ts";
import { keptUnder, STORE_MS, write } from "./kept.ts";
import { asDraft, type Pictures, withNames } from "./labels.ts";
import { PASTED, type Sent, uuid } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { oldName, recall, remember, unsentIn } from "./remember.ts";
import { keptRun, noteOf, RUN, RUNTIME } from "./run.ts";
import { soon } from "./soon.ts";
import { known, written } from "./whose.ts";

/** Texts leave their panes for the old client's "Recover unsent text", in its words. */
export interface Text { kind: "message" | "line" | "held" | "pending"; text: unknown; agent_only?: true; message_id?: unknown; v?: 2; /** It may have arrived already. */ unsure?: true; /** No pane lost it: it stands in its chat, too. */ copy?: true }

const EARLIER = "ovis:pane-lifetimes-retired:", AGENT_ONLY = "ovis:composer-agent-only:", VIEW = "ovis:view:", DAY_MS = 24 * 60 * 60_000;
const json = (raw: string): Record<string, unknown> => { try { return Object(JSON.parse(raw)); } catch { return {}; } };
const list = (kept: unknown): unknown[] => Array.isArray(kept) ? kept : [];
const waiting = (name: "pending" | "queue") => (raw: string): Text[] =>
  unsentIn(name, raw).map(({ id, text, agent_only }) => ({ kind: "pending", text, ...agent_only === true && { agent_only }, ...id !== undefined && { message_id: id } }));
/** What it keeps by a pane that somebody wrote, by the beginning of its key; the rest of that names the pane. Its own such table is `KINDS` in paneLifetime.ts. */
const TEXTS: Record<string, (raw: string, pane: string) => Text[]> = {
  "ovis:composer-draft:": (text, pane) => [{ kind: "message", text, ...recall(AGENT_ONLY + pane) !== null && { agent_only: true } }],
  "ovis:terminal-line:": (text) => [{ kind: "line", text }],
  "ovis:terminal-draft:": (raw) => { const { text, at, v } = json(raw); return v === 2 && !(Date.now() - Number(at) > DAY_MS) ? [{ kind: "held", text, v }] : []; },
  "ovis:pending:": waiting("pending"),
  "ovis:queue:": waiting("queue"),
  "ovis:card-text:": (raw) => [{ kind: "message", text: json(raw)["text"] }],
  "ovis:reply-comments:": (raw) => [{ kind: "message", text: withComments(commentsIn(raw), "") }],
};
/** The rest it keeps by a pane, worth nothing without it. */
const MARKS = [...["sending", "command", "thread"].map((mark) => `ovis:composer-${mark}:ovis:composer-draft:`), AGENT_ONLY, "ovis:pane-docs:", VIEW];

/** What somebody wrote as words alone: a long paste is its text again, and any other file its name, a picture where its label stood. */
export const inWords = async ({ text = "", files, pictures }: { text?: string; files: readonly File[]; pictures?: Pictures | undefined }): Promise<string> =>
  [text ? withNames(text, pictures) : Array.from(pictures?.values() ?? [], ({ name }) => `[${name}]`).join(" "), ...await Promise.all(files.map(async (file) => PASTED.test(file.name) ? await file.text().catch(() => `[${file.name}]`) : `[${file.name}]`))].filter(Boolean).join("\n\n");

/** The notes on changed lines (box/line-notes.tsx) that were begun for panes at `address` in another run than `run`: each with the line it is about, for an agent alone. undefined where the store does not say so in time. */
async function notesBefore(address: string, run: string): Promise<{ pane: string; text: Text; ran: string; left: () => void }[] | undefined> {
  const prefix = noteOf(address, ""), all = await soon(keptUnder<{ quote: string; text: string }>(prefix), STORE_MS, "store");
  return all && [...all].flatMap(([key, { quote, text }]) => {
    const [pane = "", ran] = key.split("|run ");
    return ran === undefined || ran === run ? [] : [{
      pane, ran, text: { kind: "message" as const, text: text.trim() ? withComments([{ id: "", quote, comment: text }], "") : "", agent_only: true as const },
      // a tab that has not heard of the new run yet may have written on
      left: () => { void write(prefix + key, undefined, (now) => (now as { text: string } | undefined)?.text === text); },
    }];
  });
}

/**
 * The PC at `address` has a new run: what somebody wrote for its panes before leaves them, as in the old client, whichever
 * of the two is open first. `own` are texts of an earlier run that only this client has. Answers how many texts
 * `left` now, how many `were` written down already, as by another tab, and whether that is `all`: one that cannot be
 * written down stays where it is, and what is kept of the panes is still of the run before.
 */
export const settle = async (
  address: string,
  run: string | (() => { run: string; pc?: PcView; runtime?: string | undefined }),
  own: readonly { pane: string; text: Text; ran?: string | undefined; left: () => void }[],
  title: (pane: string) => string | undefined,
  runtime?: string,
): Promise<ReturnType<typeof leavePanes>> => {
  const act = async (): Promise<ReturnType<typeof leavePanes>> => {
    const now = typeof run === "function" ? run() : { run, runtime }, notes = await notesBefore(address, now.run);
    const done = leavePanes(address, now.run, [...own, ...notes ?? []], title, now.runtime ?? (now.pc?.entities.get("pc") as Pc | undefined)?.runtime);
    return { ...done, all: done.all && notes !== undefined };
  };
  await known();
  // the tabs of this client hear of it at once, and what one has written another is to see
  return "locks" in navigator ? navigator.locks.request("ovis-earlier", act) : act();
};
/** A line that may have arrived is another one than the same words that never went out. */
const sameText = ({ machine_id, pane_id, kind, text, message_id, agent_only, unsure }: Record<string, unknown>): string => JSON.stringify([machine_id, pane_id, kind, text, message_id, agent_only === true, kind === "line" && unsure === true]);

/** Keeps an expired message for a PC no longer in the list where unsent texts are recovered. Answers notice flags, "" when empty, or false if storage failed. */
export async function recover(sent: Sent, title?: string): Promise<string | false> {
  if (sent.what.kind !== "message") return "";
  try { await known(); } catch (error) { console.warn(error); return false; }
  const text = await inWords(asDraft(sent.what));
  if (!text.trim()) return "";
  const flags = (sent.unsure ? "u" : "s") + (sent.what.files.some(({ name }) => !PASTED.test(name)) ? "f" : "");
  const act = (): string | false => {
    const pc = oldName(sent.address), one: Text = { kind: "pending", text, message_id: sent.request, ...sent.unsure && { unsure: true }, copy: true };
    const there = new Set(Object.keys(localStorage).filter((key) => key.startsWith("ovis:unsent:")).map((key) => sameText(json(recall(key) ?? ""))));
    if (there.has(sameText({ machine_id: pc, pane_id: sent.pane, ...one }))) return flags;
    const key = `ovis:unsent:${uuid()}`, kept = JSON.stringify({ machine_id: pc, pane_id: sent.pane, pane_title: title, run: keptRun(sent.address), at: Date.now(), ...written(), ...one });
    remember(key, kept);
    if (recall(key) !== kept) return false;
    window.dispatchEvent(new StorageEvent("storage"));
    return flags;
  };
  return "locks" in navigator ? navigator.locks.request("ovis-earlier", act) : act();
}

function leavePanes(address: string, run: string, own: readonly { pane: string; text: Text; ran?: string | undefined; left: () => void }[], title: (pane: string) => string | undefined, runtime?: string): { left: number; were: number; all: boolean } {
  const pc = oldName(address), record = recall(RUN + pc), earlier = list(json(recall(EARLIER + pc) ?? "[]"));
  const there = new Set(Object.keys(localStorage).filter((key) => key.startsWith("ovis:unsent:")).map((key) => sameText(json(recall(key) ?? ""))));
  let left = 0, were = 0, all = true;
  const now = (): { left: number; were: number; all: boolean } => ({ left, were, all });
  // `ran`: the run they were written in, by which the pane is told from a later one of the same id. The earlier client leaves it alone
  const leave = (pane: string, texts: readonly Text[], ran = record ?? undefined): boolean => texts.every((one) => {
    // what looks like a key to something is written down nowhere
    if (typeof one.text !== "string" || !one.text.trim() || (one.kind === "line" && looksLikeKey(one.text))) return true;
    if (there.has(sameText({ machine_id: pc, pane_id: pane, ...one }))) { were += 1; return true; }
    const key = `ovis:unsent:${uuid()}`, kept = JSON.stringify({ machine_id: pc, pane_id: pane, pane_title: title(pane), run: ran, at: Date.now(), ...written(), ...one });
    remember(key, kept);
    if (recall(key) !== kept) return all = false;
    left += 1;
    return true;
  });
  for (const { pane, text, ran, left } of own) if (leave(pane, [text], ran)) left();
  if (record === run) { if (runtime) remember(RUNTIME + pc, runtime); return now(); }
  // a page that is behind another one, which knows a newer run already, leaves that alone; a runtime switch may return to a run that is still alive
  const before = runtime ? recall(RUNTIME + pc) : null, switched = before !== null && before !== runtime;
  if (!switched && earlier.includes(run)) return now();
  const far = `remote:${encodeURIComponent(pc)}:`, keys = Object.keys(localStorage);
  const of = (prefix: string): { key: string; pane: string }[] => keys.flatMap((key) => {
    const pane = key.startsWith(prefix) ? key.slice(prefix.length) : "";
    return pane && (address ? pane.startsWith(far) : !pane.startsWith("remote:")) ? [{ key, pane }] : [];
  });
  for (const [prefix, texts] of Object.entries(TEXTS)) for (const { key, pane } of of(prefix)) {
    if (!leave(address ? decodeURIComponent(pane.slice(far.length)) : pane, texts(recall(key) ?? "", pane))) return now();
    remember(key, null);
  }
  // what was kept before there was such a record names no run: a text then may be of any, and how a pane was looked at is no text
  for (const mark of MARKS) if (mark !== VIEW || record !== null) for (const { key } of of(mark)) remember(key, null);
  if (switched) remember(EARLIER + pc, null);
  if (record !== null) remember(EARLIER + pc, JSON.stringify([...(switched ? [] : earlier).filter((one) => one !== record), record].slice(-16)));
  remember(RUN + pc, run);
  if (runtime) remember(RUNTIME + pc, runtime);
  return now();
}
