import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { answersNow } from "../card.tsx";
import { t as notices } from "../card-words.ts";
import { Broken } from "../broken.tsx";
import { subscribeSettings } from "../settings.ts";
import { chatSettings } from "./settings.ts";
import { type Back, Composer } from "../composer.tsx";
import { isCollie, type Pane } from "../../../../packages/wire/v1-first.ts";
import { type Draft, isSame } from "../drafts.ts";
import { isCovered } from "../back.ts";
import { lead, led } from "../go.ts";
import { joined } from "../labels.ts";
import { asDraft, outgoing } from "../labels-files.ts";
import { Held } from "../held.tsx";
import { useModel } from "../model.tsx";
import { brought, useViewEnds } from "../view.ts";
import { held, hold, KEPT, read as readHeld, subscribe as subscribeHeld } from "../holds.ts";
import { discard, isFree, takeOut } from "../holds-end.ts";
import { isAnother, runOf } from "../run.ts";
import { requestFor } from "./left-open.ts";
import { act as ask, answerTo, isOpen, isTrouble, openedIn, type Sent, uuid } from "../outbox.ts";
import { later } from "../later.ts";
import { isOn, linkTo, questionIn, workspacesOf } from "../pcs.ts";
import type { FaceProps } from "../screens/pane.tsx";
import { use, viewed } from "../used.ts";
import { t } from "./words.ts";
import { look } from "../writing.ts";
import { Aloud } from "./aloud.ts";
import { answerOf, Card } from "./card.tsx";
import { ChatBox, type Shown, useOfPc } from "./chat.tsx";
import { type Acts, RowView } from "./entries.tsx";
import { Limits } from "./notes.tsx";
import { Reaches } from "./reaches.tsx";
import { ChatReader } from "./reader.ts";
import { useShown } from "./task.tsx";
import { hasEnded, isUnwritten, rowsOf } from "./rows.ts";
import { isLeft } from "./scroll.ts";

const useChatKeys = later(() => import("./touch-keys.tsx"));
const useOpened = later(() => import("./opened.tsx"));
const useHands = later(() => import("./hands.tsx")), useGoing = later(() => import("./going.tsx"));
/** So long after they sent a command nobody expects any more to be led anywhere for it. */
const LEADS_MS = 5_000;
/** So much later at most a PC sees that a turn is over. One that says after that that the agent works is right. */
const LATE_MS = 3_000;

/** `is`, but not for longer than that at a time. */
function useBriefly(is: boolean, ms: number): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!is) return;
    const timer = setTimeout(() => setOver(true), ms);
    return () => { clearTimeout(timer); setOver(false); };
  }, [is, ms]);
  return is && !over;
}

/** What was proposed in each pane as somebody last said something there. */
const passed = new Map<string, string>();

/** The chat of a pane, with the question that waits and the box a message is written in. */
export function Chat({ pc, pane, outbox, drafts, front, behind, covered, offer, ends }: FaceProps) {
  const { address } = pc, connected = pc.connection === "live", draftKey = `${address}|${pane.id}`;
  const reader = useMemo(() => new ChatReader(address, pane.id, undefined, (conversation) => isLeft(`${draftKey}|${conversation}`)), [address, pane.id]);
  const isShown = useShown(), seen = !behind && !covered, place = workspacesOf(pc).find(({ panes }) => panes.includes(pane.id));
  useEffect(() => seen ? look(address, pane.id, reader.hear) : undefined, [address, pane.id, reader, seen]);
  const conversation = useSyncExternalStore(reader.subscribe, () => reader.view()?.conversation);
  const known = isOn(pc), ofPc = useOfPc(pc);
  useEffect(() => { if (!known) reader.cut(); }, [reader, known]);
  // at first, with each connection, and whenever the PC says that there is more
  useEffect(() => { if (connected) void reader.news(); }, [reader, connected, pane.chat, pane.status]);
  const all = useSyncExternalStore(outbox.subscribe, outbox.items);
  const sent = useMemo(() => all.filter((item) => item.address === address && item.pane === pane.id), [all, address, pane.id]);
  // once its record says that the turn is over, nothing here says any more that it works
  const works = pane.status === "working" && !pane.background, isOver = useBriefly(useSyncExternalStore(reader.subscribe, () => works && hasEnded(reader.view(), sent)), LATE_MS);
  // what its agent proposed to say next is answered by any message: its PC tells so only once a turn has begun, and an older
  // reading may still come. What it proposes after that turn is another one, also in the same words
  const proposal = `${pane.since} ${pane.suggestion}`, isPast = passed.get(draftKey) === proposal, answers = useCallback(() => { passed.set(draftKey, proposal); }, [draftKey, proposal]);
  useLayoutEffect(() => { if (pane.status === "working") passed.delete(draftKey); }, [pane.status, draftKey]);
  const now = useMemo((): Pane => ({ ...pane, ...isOver && { status: "done" }, ...isPast && { suggestion: undefined } }), [pane, isOver, isPast]);
  const asks = questionIn(pc, pane.id), model = useModel(address, pane, reader, asks?.id);
  // what its program asks about a change made here its PC answers itself
  const question = asks && model.asks(asks.id) ? undefined : asks;
  const keysOn = useSyncExternalStore(subscribeSettings, () => chatSettings.keyRow) && !pc.watch && !isCollie(pane.id);
  const keys = useChatKeys(keysOn);
  const terminal = useMemo(() => isCollie(pane.id) ? null : <a className="text-accent" href={linkTo(pc, pane.id, "terminal")} data-replace {...use(...viewed("terminal", "pane", pane.agent))}>{t.seeTerminal}</a>, [pc.address, pane.id, pane.agent?.id]);
  // to go on, or to try again, is nothing to say to who has not begun
  const unsaid = useSyncExternalStore(reader.subscribe, () => reader.view()?.entries.length === 0);
  const chat = useRef<Shown>(null);
  /** A message goes with the run it is written in: in the next one the pane may be another agent's. */
  const run = runOf(pc), ofRun = useCallback((what: Sent["what"]): Sent["what"] => what.kind === "message" ? { ...what, run } : what, [run]);
  /** Whoever says something wants to see it there, and what comes of it, also from further up. */
  const send = useCallback((what: Sent["what"], request?: string): Promise<void> => { if (what.kind === "message") { answers(); chat.current?.toEnd(); } return outbox.send(address, pane.id, ofRun(what), request); }, [outbox, address, pane.id, ofRun, answers]);
  const kept = useSyncExternalStore(subscribeHeld, held);
  /** What is held for it, as the chat shows what did not go. */
  const waiting = useMemo(() => [...kept.values()].filter((one) => one.address === address && one.pane === pane.id).sort((a, b) => a.made - b.made)
    .map(({ request, made, what, run: of }): Sent => ({ request, address, pane: pane.id, made, what, state: "expired", settled: made, waits: isAnother(pc, of) ? "before" : "now" })), [kept, address, pane.id, run]);
  const shows = useMemo(() => waiting.length > 0 ? [...sent, ...waiting] : sent, [sent, waiting]);
  const act = useMemo((): Acts => ({
    terminal,
    now: pc.watch ? null : async () => {
      const receipt = await ask(`${address}/v1/panes/${encodeURIComponent(pane.id)}/now`, { request: uuid() });
      if (receipt) await reader.read();
      return receipt;
    },
    forget: ({ request, waits }) => { if (waits) void discard(request); else outbox.forget(request); },
    recorded: (sent, entry) => outbox.recorded(sent, entry),
    showed: (sent) => outbox.showed(sent),
    again: pc.watch ? null : ({ request, what, draft, state, waits }) => {
      const goes = (to: Sent["what"]): void => {
        if (waits) {
          // until its PC is there nobody can say whether that terminal is still the same
          if (!connected) return setLacks(t.connection.lost);
          answers();
          chat.current?.toEnd();
          return void outbox.release(KEPT + request, isFree, address, pane.id, ofRun(to)).then(readHeld);
        }
        outbox.forget(request);
        void send(to);
      };
      // one that was held for another conversation is not said in this one: its PC refuses it, and says why
      if (waits && what.kind === "message") return goes({ ...what, files: what.files.map((file) => ({ ...file, path: undefined })), begun: undefined, ...(what.conversation === null || reader.end().conversation === what.conversation) && reader.view() && reader.end() });
      // an answer goes with what it answers: by now the agent may think of something else
      goes(what.kind === "message" ? { ...what, files: state === "expired" ? what.files.map((file) => ({ ...file, path: undefined })) : what.files, begun: undefined, ...reader.view() && reader.end(), over: draft ?? what.over } : { kind: "message", text: `${[what.question.prose && what.question.about, what.question.text].filter(Boolean).join("\n").replace(/^/gm, "> ")}\n\n${answerOf(what)}`, files: [], ...reader.end() });
    },
    edit: ({ request, what, waits }) => {
      const comes = (it: Sent["what"]): void => { if (it.kind === "message") drafts.add(draftKey, asDraft(it)); };
      if (waits) return void takeOut(request, async (it) => {
        const before = drafts.of(draftKey);
        comes(it);
        const added = drafts.of(draftKey);
        if (await drafts.saved() !== false) return true;
        // it stays held, and is not in the box as well, unless somebody went on there
        if (isSame(drafts.of(draftKey), added)) drafts.put(draftKey, before);
        return false;
      });
      outbox.forget(request);
      comes(what);
    },
  }), [terminal, outbox, send, answers, ofRun, drafts, reader, address, pane.id, draftKey, pc.watch, connected]);
  // of a press and what comes of it nothing may be told twice
  const busy = question !== undefined || (now.status === "working" && !now.background) || sent.some((one) => one.what.kind === "message" && (isOpen(one) || (one.state === "delivered" && one.entry === undefined && !one.opened && !one.shown && !isUnwritten(one))));
  const { program, look: lookAt } = model, limits = useMemo(() => ({ reader, live: connected, ways: pc.watch ? null : {
    at: `${address}/v1/panes/${encodeURIComponent(pane.id)}/later`, word: t.quickReplies[0]!, say: () => send({ kind: "message", text: t.quickReplies[0]!, files: [], ...reader.end() }), models: program ? () => lookAt("model") : null, busy,
  } }), [reader, connected, address, pane.id, pc.watch, send, program, lookAt, busy]);
  // a view that a command opened is only in the terminal: it leads there, but nobody who has gone on to something else
  const view = openedIn(sent);
  useViewEnds(`${address}/v1/panes/${encodeURIComponent(pane.id)}`, view?.request, seen && connected && isShown, (request) => outbox.forget(request));
  useEffect(() => {
    const next = drafts.of(draftKey), writes = next.text !== "" || next.files.length > 0 || document.activeElement?.matches(":read-write:not(.composer [role=combobox])");
    if (!view || !front || document.hidden || isCovered() || writes || Date.now() - view.made > LEADS_MS) return;
    led.at = performance.now();
    brought.by = view.request;
    lead(linkTo(pc, pane.id, "terminal"), true);
  }, [view?.request]);
  const saysWhy = (why: Sent["why"] | undefined, noEnter: true | undefined): void => { if (why || noEnter) setLacks(why ? t.why[why] : notices.messageUnclear); };
  // into the box, with their files where they were sent from here, before what was begun since; and out of the chat, whose record does not have them
  const returned = (messages: Back): void => {
    const all = messages.map(({ request, text }): Draft => {
      const { what, why, noEnter } = outbox.items().find((item) => item.request === request) ?? {};
      outbox.forget(request);
      saysWhy(why, noEnter);
      return what?.kind === "message" ? asDraft(what) : { text, files: [] };
    });
    all.push(drafts.of(draftKey));
    drafts.put(draftKey, all.reduce((before, next) => joined(before, next)));
  };
  // every window on this chat sees that its PC did not take one, and they have one box: the first takes it. `puts` does it at once, without harm to what is being composed there
  const recovers = async (requests: readonly string[], puts: (then: () => void) => void): Promise<void> => {
    // the last first, as each goes before what is there
    for (const request of requests.toReversed()) await outbox.take(request, () => {
      const { what, why, noEnter } = outbox.items().find((item) => item.request === request) ?? {};
      // the pane may have gone on to another conversation while the store was asked, or somebody away from this chat
      if (what?.kind !== "message" || !lostNow.current.includes(request)) return false;
      puts(() => { saysWhy(why, noEnter); drafts.put(draftKey, joined(asDraft(what), drafts.of(draftKey))); });
      return true;
    }, true);
  };
  // A late receipt can belong to a different conversation or a previous run with the same pane id.
  const [lacks, setLacks] = useState<string | null>(null), lost = sent.some((one) => one.what.kind === "message" && isOpen(one)) ? [] : sent.flatMap(({ request, what, state, why, noEnter }) => {
    if (what.kind !== "message") return [];
    const refused = state === "refused" && (why === "not_installed" || why === "signed_out" || why === "linked" || why === "too_old" || why === "other_rules" || why === "other_tools" || why === "lacks" || (what.begun && (why === "conversation" || why === "no_agent")));
    const stopped = state === "unclear" && noEnter && connected && what.run === run && what.conversation === conversation;
    return refused || stopped ? [request] : [];
  });
  const lostNow = useRef<readonly string[]>([]);
  useLayoutEffect(() => { lostNow.current = lost; return () => { lostNow.current = []; }; });
  const opened = useOpened((pane.handed ?? pane.page) !== undefined), hands = useHands((pane.hands ?? []).length > 0), going = useGoing(pc.watch && pane.agent !== null);
  const last = question && answerTo(sent, address, question), taken = last?.state === "delivered" ? last.request : undefined;
  // one that was taken before the question came up: somebody has come back to it since
  const [came, setCame] = useState({ question: question?.id, past: taken });
  if (came.question !== question?.id) setCame({ question: question?.id, past: taken });
  const answered = last?.request === came.past ? undefined : last;
  const answer = (options: string[], text: string | null): void => {
    if (!question) return;
    answersNow(question.id);
    // of the keys pressed into one dialog only the last one is worth a word
    if (question.screen && answered) outbox.forget(answered.request);
    void send({ kind: "answer", question, options, text, conversation: conversation ?? undefined });
  };
  return (
    <Reaches pc={pc} pane={pane}>
      <Aloud reader={reader} address={address} pane={pane} question={question} sent={sent} here={front} live={connected} />
      {/* one can still answer and write, and sees what did not go */}
      <Held of={conversation} instead={(again, error) => <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-safe-4 pb-2"><Broken again={again} error={error} />{rowsOf([], shows.filter((one) => isOpen(one) || isTrouble(one) || one.waits), { resting: false, thinking: false }).map((row) => <RowView key={row.id} row={row} reader={reader} act={act} />)}</div>}><Limits.Provider value={limits}><ChatBox ref={chat} reader={reader} pc={ofPc} pane={now} sent={shows} carded={question?.id} act={act} drafts={pc.watch || !pane.agent ? null : drafts} draftKey={draftKey} front={front} inSight={seen} offer={offer} ends={ends} /></Limits.Provider></Held>
      {question && <Card key={question.id} address={address} question={question} behind={behind} sent={answered} drafts={drafts} answer={answer} watch={pc.watch} terminal={terminal} />}
      {hands && pane.hands && pane.hands.length > 0 && <hands.Hands pc={pc} hands={pane.hands} asks={question !== undefined} behind={behind} outbox={outbox} drafts={drafts} />}
      {opened && pane.agent && (pane.handed ? <opened.Handed pc={pc} pane={pane} /> : pane.page && <opened.Opened key={pane.page.at} pc={pc} pane={pane.id} page={pane.page} />)}
      {pc.watch && <footer className="@container mx-auto w-full max-w-[calc(var(--chat-width)+2rem)] flex-none px-safe-4 pt-1 pb-4 max-wide:pb-[calc(1rem+env(safe-area-inset-bottom,0px))]"><div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
        {going && pane.agent && <going.Going address={address} pane={now} seen={seen} live={connected} watch />}<p className="text-sm text-dim">{t.onlyWatches}</p>
      </div></footer>}
      {/* a dialog that only the terminal can answer leaves nothing to write */}
      {!pc.watch && pane.agent && (!question || question.write || question.options.length > 0) && <Composer address={address} pane={now} front={front} seen={seen} live={connected} earlier={place && (() => import("../new.tsx").then(({ earlierOf }) => earlierOf(pc, place, pane)).catch(() => null))} unsaid={unsaid} drafts={drafts} draftKey={draftKey} model={model} asked={question && { question, answered, answer }} conversation={() => reader.end().conversation}
        lacks={lacks} lost={lost} recovers={recovers} returned={returned}
        holds={() => { const end = reader.end(); return (text, files, pictures) => { chat.current?.toEnd(); return hold({ request: uuid(), address, pane: pane.id, made: Date.now(), run, what: { kind: "message", text, files: outgoing({ files, pictures }), ...end } }); }; }}
        send={(text, files, pictures, mark) => {
          const all = outgoing({ files, pictures });
          setLacks(null);
          return send({ kind: "message", text, files: all, ...reader.end() }, mark === undefined ? undefined : requestFor(mark, text, all.map(({ file }) => file)));
        }} />}
      {keys && front && seen && keysOn && pane.agent && !asks && <keys.TouchKeys key={draftKey} address={address} pane={pane.id} agent={pane.agent.id} connected={connected} run={run} conversation={conversation} />}
    </Reaches>
  );
}
