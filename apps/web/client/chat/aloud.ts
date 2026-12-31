import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Pane, Question } from "../../../../packages/wire/v1.ts";
import { isOpen, type Sent } from "../outbox.ts";
import { aboutOf, wordsOf } from "../card.tsx";
import { say } from "../spoken.tsx";
import { t as card } from "../card-words.ts";
import { plainly } from "./foot.tsx";
import type { ChatReader } from "./reader.ts";
import { isPersons } from "./rows.ts";
import { t } from "./words.ts";

/** The record of an agent may get its last words a moment after the agent rests. */
const SETTLES_MS = 1_000;

/** The questions that were said: who comes back to one that still waits knows it. */
const asked = new Set<string>();
const seen = (changed: () => void): (() => void) => { document.addEventListener("visibilitychange", changed); return () => document.removeEventListener("visibilitychange", changed); };

/**
 * Has a screen reader say what comes in the chat somebody is at (`here`), each thing once: a question at once, that a message
 * went, and the last words of a turn when it is over, or once somebody sees the page again. The steps in between and an answer that grows would be read without an end.
 */
export function Aloud({ reader, address, pane, question, sent, here, live }: { reader: ChatReader; address: string; pane: Pane; question: Question | undefined; sent: readonly Sent[]; here: boolean; live: boolean }): null {
  const hidden = useSyncExternalStore(seen, () => document.hidden), hears = here && live && !hidden;
  // what could not be read at first is said once it can be
  const key = question && `${address}|${question.id}|${question.text !== ""}`;
  useEffect(() => {
    if (!hears || !question || asked.has(key!)) return;
    asked.add(key!);
    say(`${[card.question, question.place].filter(Boolean).join(" ")}: ${[wordsOf(question) || card.unreadable, question.plan ? plainly(question.about!) : aboutOf(question)].filter(Boolean).join(" ")}`);
  }, [hears, key]);

  // who sees the page sees no word of it
  const going = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    // what went while nobody saw the page is said once somebody does
    if (here && hidden) return;
    if (here && sent.some(({ request, what, state, opened }) => what.kind === "message" && state === "delivered" && !opened && going.current.has(request))) say(t.sent);
    going.current = new Set(sent.filter(isOpen).map(({ request }) => request));
  }, [here, hidden, sent]);

  const view = useSyncExternalStore(reader.subscribe, reader.view), heard = useSyncExternalStore(reader.subscribe, reader.heard), conversation = view?.conversation;
  // of one that nobody knows the status of it may be only a step, and so it is where anything but the text ends the turn
  const resting = pane.status === "done" || pane.status === "idle" || (pane.status === "working" && pane.background === true);
  const turn = view?.from === "record" && !view.writing ? view.entries.slice(view.entries.findLastIndex(isPersons) + 1) : [];
  const last = turn.findLast((entry) => entry.type !== "files" && (entry.type !== "note" || entry.failed || entry.of === "stop"));
  const answer = last?.type === "text" ? !last.update : last?.type === "note" && last.failed, id = answer ? last!.id : null, words = !answer || !("text" in last!) ? "" : last.type === "note" && last.limit ? t.limit : last.type === "note" && last.of === "cut" ? t.cutHere : plainly(last.text).trim();
  /** The last answer that needs no word any more, and its conversation: null while there is no record. */
  const told = useRef<{ of: string | null; id: string | null }>(undefined);
  useEffect(() => {
    if (!here) { told.current = undefined; return; }
    if (!live || !heard || conversation === undefined) return;
    if (conversation === null) { told.current ??= { of: null, id: null }; return; }
    // what stood there when somebody came is not said, but the first answer of a new conversation is
    if (told.current?.of === null) told.current = { of: conversation, id: null };
    else if (told.current?.of !== conversation) told.current = { of: conversation, id: resting ? id : null };
    if (hidden || !resting || id === null || id === told.current.id) return;
    const timer = setTimeout(() => { told.current = { of: conversation, id }; say(words); }, SETTLES_MS);
    return () => clearTimeout(timer);
  }, [here, live, heard, hidden, conversation, resting, id, words]);
  return null;
}
