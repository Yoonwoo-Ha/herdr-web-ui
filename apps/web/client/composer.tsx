import { ArrowUp, ChevronsRight, File as FileIcon, LoaderCircle, Pause, Plus, Square, X } from "lucide-react";
import { type ClipboardEvent, type DragEvent, type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { isCollie, Commands, NamedFiles, type Pane, type Question, type Receipt } from "../../../packages/wire/v1.ts";
import { nameOf } from "./box/files.ts";
import { answeredBy, askedIn, useMeant } from "./card.tsx";
import { cardOf, shownName } from "./chat/card.tsx";
import { goWith, MOST, useComments, usePassage, went, withComments } from "./chat/comments.ts";
import { isPicture } from "./chat/rows.ts";
import { attach as come, drop, isReading, pass, sendOnceRead, useComing } from "./coming.ts";
import { askUnsent, type Drafts, isSame, useLeft } from "./drafts.ts";
import { go, isFree } from "./go.ts";
import { isHold } from "./hold-key.ts";
import { composes, useKey } from "./keys.ts";
import { onceWhole } from "./once-whole.ts";
import { Kind } from "./kind.tsx";
import { labelled } from "./labels-files.ts";
import { freeIn, labelOf, labelsIn, NO_PICTURES, numberedBeside, type Pictures, samePictures, standing } from "./labels.ts";
import { between, brokenBy, type Change, changeOf, follow, Steps, untouched } from "./labels-edit.ts";
import { keep, kept, onKept } from "./kept.ts";
import { later } from "./later.ts";
import { type ModelControl, ModelPill, type Part } from "./model.tsx";
import { act, isTrouble, PASTED, type Sent, stopsWith, uuid } from "./outbox.ts";
import { shortOf, TOOL } from "./parts.tsx";
import { leftIn } from "./remember.ts";
import { isHeic } from "./photo.ts";
import { pickedIn } from "./picked.ts";
import { chatSettings as settings, useOffers } from "./chat/settings.ts";
import { swipeTakes } from "./swipe-takes.ts";
import { fitting } from "./upload.ts";
import { shows, use, usedAt } from "./used.ts";
import { fetch } from "./way.ts";
import { t } from "./chat/words.ts";
import "./written.css";

const useAside = later(() => import("./chat/aside.tsx")), useShots = later(() => import("./chat/shots.tsx")), useGoing = later(() => import("./chat/going.tsx")), useAllows = later(() => import("./allows.tsx"));

/** So much pasted text comes as a file, which `PASTED` tells from others: that can be put into the box after all. */
const LONG_SIGNS = 1_500, LONG_LINES = 25;
/** Whether a keyboard of Android may be at the box, also that of a large phone which says that it is a PC. Those of Apple and Windows need no `stir`. */
const hasAndroidKeys = (): boolean => /Linux|Android/.test(navigator.platform) && matchMedia("(any-pointer: coarse)").matches;
/** A second tap comes within this; and so long somebody may press again for an agent that has not begun. */
const TWICE_MS = 1_000, WAITS_MS = 5_000;
/** So near the limit the box says how much fits. */
const FEW_LEFT = 200;

/** Where a keyboard is at hand a pane is opened to write to it. */
const typing = matchMedia("(pointer: fine) and (min-width: 769px)");

/** The one button at the end of the row. */
const ROUND = "grid size-8.5 flex-none place-items-center touch:size-11 [&>i]:grid [&>i]:size-8 [&>i]:place-items-center [&>i]:rounded-full [&>i]:bg-primary [&>i]:text-on-primary aria-disabled:[&>i]:opacity-70";

type Command = Commands["commands"][number];

const written = ({ name, sign }: Command): string => (sign ?? "/") + name;
/** The word the caret stands in, as far as it is typed, with where it begins and ends, if it may be a command or, behind `@`, a file or a skill: no price is, no path one goes back into and no address of a mail. */
function begun(text: string, caret: number): { typed: string; from: number; to: number } | null {
  const typed = /(?:^|\s)([/$](?!\d)\S*)$|(?:^|[^\w.%+-])(@[^\s@]*)$/.exec(text.slice(0, caret))?.slice(1).find(Boolean), rest = /^(?:(?!\[Image #\d+\])\S)*/.exec(text.slice(caret))![0];
  return typed === undefined || (typed[0] !== "@" && rest.includes("/")) || (typed === "$" && /^\d/.test(rest)) ? null : { typed, from: caret - typed.length, to: caret + rest.length };
}
/** Whether a path has these letters in this order. */
function fits(path: string, letters: string): boolean {
  let at = -1;
  for (const letter of letters) if ((at = path.indexOf(letter, at + 1)) < 0) return false;
  return true;
}
/** One row of the menu, and the words it puts into the box. */
interface Offer { words: string; name: string; about: string; /** Only a guess: what was typed is no part of its name. */ guess?: true; /** Its path, where it is a file. */ file?: string }
/** The commands that begin with that word, and after them, where it begins the message, those that contain it, that have its letters in this order, or whose description has a word that begins so: behind an `@` that may be a file. */
function matching(commands: readonly Command[], { typed, from }: { typed: string; from: number }): (readonly [Command, rank: number])[] {
  const sign = typed[0], name = typed.slice(1).normalize("NFC").toLowerCase(), few = name.length < 2;
  const rank = (command: Command): number => {
    const own = command.name.normalize("NFC").toLowerCase(), at = (command.sign ?? "/") === sign ? own.indexOf(name) : -2;
    if (at === 0) return from === 0 || command.inside ? 0 : 4;
    if (at === -2 || from !== 0 || sign === "@") return 4;
    return at > 0 ? 1 : few ? 4 : fits(own, name) ? own[0] === name[0] ? 2 : 2.5 : command.about.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(name)) ? 3 : 4;
  };
  const ranks = commands.map((command) => [command, rank(command)] as const);
  return [0, 1, 2, 2.5, 3].flatMap((wanted) => ranks.flatMap(([command, rank]) => rank === wanted ? [[command, rank] as const] : []));
}

/** What was last copied or cut out of a box with labels in it, and what was dragged there, so that their pictures come along to where it is put in, also in another box or window. Its `id` goes beside the words: the same words from elsewhere are words alone. */
interface Taken { id: string; text: string; pictures: Pictures }
const taken = new Map<string, Taken>(), KINDS = ["copied", "dragged"], TAKEN = "application/x-ovis-labels", MOST_TAKEN = 6;
function know(it: Taken): void {
  taken.set(it.id, it);
  if (taken.size > MOST_TAKEN) taken.delete(taken.keys().next().value!);
}
// each window has it before somebody comes there with it, so that nothing waits as it is put in
const fetched = (kind: string): void => void kept<Taken>(kind).then((there) => { if (there) know(there); }, (error: unknown) => { console.warn(error); });
for (const kind of KINDS) fetched(kind);
onKept((key) => { if (KINDS.includes(key)) fetched(key); });
function take(kind: string, data: DataTransfer, text: string, pictures: Pictures): void {
  const it = { id: uuid(), text, pictures };
  know(it);
  void keep(kind, it);
  data.setData("text/plain", text);
  data.setData(TAKEN, it.id);
}
/** What came with `data`: null where no labels did, undefined where their pictures are not here. */
const broughtBy = (data: DataTransfer): Taken | null | undefined => { const id = data.getData(TAKEN); return id === "" ? null : taken.get(id); };
let moving = NO_PICTURES;

/** What an agent that was stopped had not begun on. */
export type Back = NonNullable<Extract<Receipt, { result: "delivered" }>["back"]>;

/** The question above the box, which then takes its answer: a number, or words where the question takes some. */
interface Asked { question: Question; answered: Sent | undefined; answer: (options: string[], text: string | null) => void }

/** On a phone the end of the chat runs on under the box, `--over` deep, which lets it through like frosted glass; not with anything between them. */
const OVER = "over max-wide:-mt-(--over,0px) max-wide:bg-[linear-gradient(transparent,var(--panel)_2rem)]";
const GLASS = "max-wide:bg-raised/80 max-wide:backdrop-blur-[20px] max-wide:backdrop-saturate-180 max-wide:contrast-more:bg-raised max-wide:contrast-more:backdrop-filter-none";

/** Where a message is written. What stands in the box belongs to the browser: a script that sets it breaks Korean and Japanese input. */
export function Composer({ address, pane, front, seen, live, unsaid, earlier, drafts, draftKey, model, asked, lacks, lost, conversation, send, holds: holdsIn, recovers, returned }: { address: string; pane: Pane; front: boolean; /** Its chat is on the screen. */ seen: boolean; /** Its PC is there. */ live: boolean; /** Where the earlier conversations of its folder are listed; null where that list has none of its program. */ earlier: (() => Promise<string | null>) | undefined; /** Nobody has said anything in this chat yet. */ unsaid: boolean; drafts: Drafts; draftKey: string; model: ModelControl; asked: Asked | undefined; /** Why what is in the box again did not go. */ lacks: string | null; /** The requests of what did not go, and comes back into the box by `recovers`. */ lost: readonly string[]; recovers: (requests: readonly string[], puts: (then: () => void) => void) => Promise<void>; conversation: () => string | null; send: (text: string, files: readonly File[], pictures: Pictures, mark?: string) => Promise<void>; /** What keeps a message in this conversation, as it is now, until somebody sends it from the chat; false where it could not. */ holds: () => (text: string, files: readonly File[], pictures: Pictures) => Promise<boolean>; /** Takes that, and what a stop gave back. */ returned: (messages: Back) => void }) {
  const box = useRef<HTMLTextAreaElement>(null), picker = useRef<HTMLInputElement>(null);
  const given = useSyncExternalStore(drafts.subscribe, drafts.given);
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.of(draftKey));
  useKey("write", front ? () => box.current?.focus({ preventScroll: true }) : undefined);
  /** The row of the menu that somebody moved to, by its words: the PC may answer with other rows meanwhile. */
  const [marked, setMarked] = useState<string | null>(null);
  const [closed, setClosed] = useState("");
  const [dragged, setDragged] = useState(false);
  /** Why what was typed to a question went nowhere. */
  const [refused, setRefused] = useState<string | null>(null);
  const empty = !draft.text.trim() && draft.files.length === 0, pictures = draft.pictures ?? NO_PICTURES;
  const comments = useComments(draftKey), passage = usePassage(), shots = useShots([...pictures.values(), ...draft.files].some((file) => isPicture(file) || isHeic(file))), going = useGoing(pane.agent !== null), allows = useAllows(pane.allows !== undefined);
  // none goes before somebody could see that it waits
  const waiting = (text: string) => asked || !passage ? [] : goWith(draftKey, text), carried = waiting(draft.text);
  const { files: coming, waits } = useComing(draftKey), reads = coming.filter(isReading).length > 0, unread = coming.filter(({ failed }) => failed), nothing = empty && !reads && carried.length === 0;
  const at = `${address}/v1/panes/${encodeURIComponent(pane.id)}`;
  const many = useSyncExternalStore(drafts.subscribe, () => leftIn(draftKey)), old = useLeft(many > 0);

  useEffect(() => { if (front && typing.matches && isFree()) box.current!.focus(); }, [front]);
  const [commands, setCommands] = useState<readonly Command[]>([]);
  const [caret, setCaret] = useState(0), signs = !asked && /(?:^|\s)(?:[/$](?!\d)|@)/.test(draft.text);
  const aside = useAside(!asked && draft.text.trimStart().startsWith("/"));
  useEffect(() => {
    if (!signs) return;
    const over = new AbortController();
    // an agent without a list has no menu; the command is typed as before
    fetch(`${at}/commands`, { signal: over.signal }).then(async (answer) => { if (answer.ok) setCommands(Commands.parse(await answer.json()).commands); }).catch(() => {});
    return () => { over.abort(); setCommands([]); };
  }, [at, signs, pane.agent?.id, pane.folder]);
  const word = !asked && closed !== draft.text ? begun(draft.text, caret) : null, meant = word?.typed[0] === "@" ? word.typed.slice(1) : null;
  const [found, setFound] = useState<readonly string[]>([]);
  // until the PC has answered, those of its last answer that the letters still fit
  const files = !meant ? [] : found.filter((path) => fits(path.normalize("NFC").toLowerCase(), meant.normalize("NFC").toLowerCase()));
  useEffect(() => {
    if (!meant) return setFound([]);
    const over = new AbortController(), wait = setTimeout(() => {
      fetch(`${at}/files?${new URLSearchParams({ named: meant })}`, { signal: over.signal }).then(async (answer) => { setFound(answer.ok ? NamedFiles.parse(await answer.json()).files : []); }).catch(() => {});
    }, 80);
    return () => { clearTimeout(wait); over.abort(); };
  }, [at, meant]);
  const named: readonly Offer[] = !word || /\S$/.test(draft.text.slice(0, word.from)) ? [] : matching(commands, word).map(([command, rank]) => ({ words: written(command), name: written(command), about: command.about, ...rank > 1 && { guess: true as const } }));
  // a skill goes before a file of the same name, as its agent has it
  const menu = [...named, ...files.map((path): Offer => ({ words: `@${path}`, name: nameOf(path), about: path.slice(0, -nameOf(path).length), file: path })).filter(({ words }) => named.every((other) => other.words !== words))];
  // of mere guesses none is chosen until somebody moves to it, for Enter sends what was typed
  const own = menu.findIndex(({ words }) => words === marked), chosen = own >= 0 ? own : menu.length === 0 || menu[0]!.guess ? -1 : 0;
  // a path is no command, and `/btw` is Ovis's own
  const unknown = word?.from === 0 && menu.length === 0 && commands.length > 0 && /^\/[\p{L}\p{N}_:-]+$/u.test(word.typed) && !"/btw".startsWith(word.typed);

  const composing = useRef<symbol | null>(null);
  /** Takes the blank of `stir` out of the box, if it still stands there. */
  const settles = useRef<() => void>(undefined);
  /** What the box held, for the labels in it; where files that are still read were chosen; and the pictures of what a change is about to bring. */
  const steps = useRef(new Steps()), places = useRef(new Set<{ at: number }>()), brings = useRef(NO_PICTURES), making = useRef(false), last = useRef(0), held = useRef<{ from: number; to: number } | null>(null);
  // what came from elsewhere is put into the box; what was typed there already stands in it, and what is being composed wins
  const follows = (): void => {
    settles.current?.();
    const { text, pictures = NO_PICTURES } = drafts.of(draftKey), field = box.current!;
    if (composing.current && field.value !== text) return;
    if (field.value !== text) field.value = text;
    if (steps.current.now?.text !== text || !samePictures(steps.current.now.pictures, pictures)) steps.current.begin(text, pictures);
  };
  useLayoutEffect(follows, [given, drafts, draftKey]);
  // grows with its words where the browser does not do so by itself
  useLayoutEffect(() => {
    if (CSS.supports("field-sizing", "content")) return;
    const field = box.current!, form = field.form!;
    // what stands around it keeps its room meanwhile: a chat that is higher for a moment is taken off its end
    form.style.height = `${form.offsetHeight}px`;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
    form.style.height = "";
  }, [draft.text, given]);

  /** When the one button turned under a finger that may come down again, or was pressed to send. By what somebody does elsewhere in the box it does not: they look for it anew. */
  const mine = useRef(false), turned = useRef(-Infinity), came = useRef(-Infinity), pressed = useRef(-Infinity), byHand = (): void => { mine.current = true; turned.current = came.current = pressed.current = -Infinity; setTimeout(() => { mine.current = false; }); };
  const write = (text: string, files = drafts.of(draftKey).files, pictures = drafts.of(draftKey).pictures): void => { if (!making.current) { setMarked(null); setClosed(""); setRefused(null); if (model.trouble) model.look(null); } if (steps.current.now?.text !== text) steps.current.begin(text, standing(text, pictures)); drafts.write(draftKey, { text, files, pictures, to: !text.trim() ? undefined : draft.text.trim() ? draft.to : asked?.question.id }); };
  const applyEdit = (text: string, pictures: Pictures, caret: number, change: Change): void => {
    held.current = null;
    last.current = caret;
    for (const place of places.current) place.at = follow(place.at, change, text);
    write(text, undefined, pictures);
    setCaret(caret);
  };
  /** What somebody, or `change`, did in the box. A label and its picture come and go together, and nothing of a label stays alone. */
  const edited = (how = ""): void => {
    const { value: text, selectionStart: caret } = box.current!, { text: before, pictures: had } = steps.current.now!, by = how === "historyUndo" ? -1 : how === "historyRedo" ? 1 : null, isDrop = how === "insertFromDrop", change = changeOf(before, text, caret, isDrop ? { from: caret, to: caret } : held.current), dropped = isDrop ? moving : NO_PICTURES, stay = untouched(before, had, change);
    // a number that is on both sides of it, and not of the same picture
    const differs = ({ n }: { n: number }): boolean => stay.get(n) !== dropped.get(n), collides = isDrop && (labelsIn(`${text.slice(0, change.from)}\0${text.slice(change.end)}`).some((label) => dropped.has(label.n) && differs(label)) || labelsIn(text.slice(change.from, change.end)).some((label) => stay.has(label.n) && differs(label)));
    if (isDrop) moving = NO_PICTURES;
    const back = by && steps.current.go(text, by), pictures = back ?? standing(text, new Map([...collides ? [] : dropped, ...stay, ...brings.current]));
    if (!back) steps.current.add(text, pictures, how, change, composing.current);
    applyEdit(text, pictures, caret, change);
    if (collides && !putIn({ text: text.slice(change.from, change.end), pictures: dropped }, change.from, change.end)) replace(change.from, change.end, "");
    const broken = by === null ? brokenBy(before, had, change) : [];
    if (broken.length > 0) composed(() => { for (const [from, to] of broken) replace(from, to, ""); });
  };
  /** As if somebody did it, so that the browser can take it back. A phone's keyboard does not come up for it: without the focus it is written there at once. */
  const replace = (from: number, to: number, text: string, bringing = NO_PICTURES): void => {
    const field = box.current!, { selectionStart, selectionEnd } = field, moved = (at: number): number => at < from ? at : from + text.length + Math.max(0, at - to);
    // but nobody is called away from elsewhere
    if (front && typing.matches && (document.activeElement === document.body || field.closest(".composer")!.contains(document.activeElement))) field.focus({ preventScroll: true });
    brings.current = bringing;
    held.current = { from, to };
    making.current = true;
    let done = false;
    if (document.activeElement === field) {
      field.setSelectionRange(from, to);
      done = document.execCommand(text ? "insertText" : "delete", false, text);
    }
    if (!done) field.setRangeText(text, from, to, "end");
    // not every browser tells of what a page did itself
    if (steps.current.now!.text !== field.value || [...bringing].some(([n, file]) => steps.current.now!.pictures.get(n) !== file)) edited();
    brings.current = NO_PICTURES;
    making.current = false;
    // who was elsewhere in the box stays there
    if (selectionStart !== from || selectionEnd !== to) { field.setSelectionRange(moved(selectionStart), moved(selectionEnd)); setCaret(moved(selectionStart)); }
  };
  /** The labels with a picture in the box now. */
  const labels = () => labelsIn(box.current!.value).filter(({ n }) => drafts.of(draftKey).pictures?.has(n));
  /** From `from` to `to`, with the whole of each label of which that has a part. */
  const wholly = (from: number, to: number): readonly [from: number, to: number] => {
    const cut = labels().filter((label) => label.from < to && label.to > from);
    return [Math.min(from, ...cut.map(({ from }) => from)), Math.max(to, ...cut.map(({ to }) => to))];
  };
  /** Takes a picture out, with all its labels. */
  const takeOut = (n: number): void => { for (const { from, to } of labelsIn(box.current!.value).filter((label) => label.n === n).reverse()) replace(from, box.current!.value[to] === " " ? to + 1 : to, ""); };
  /** Puts files that are read into the box, the pictures at `at` by their labels. */
  const bring = (files: readonly File[], at: number): void => {
    settles.current?.();
    const field = box.current!, { value } = field;
    // an answer takes none: they wait for the message after it
    if (asked) return drafts.add(draftKey, { text: "", files });
    const all = labelled(files, freeIn(withComments(carried, value))), inside = labels().find(({ from, to }) => from < at && at < to);
    // a command stays the first word
    const from = Math.min(Math.max(inside?.to ?? at, /^\/\S+/.exec(value)?.[0].length ?? 0), value.length), rest = value.slice(from);
    const text = all.text && `${/\S$/.test(value.slice(0, from)) ? " " : ""}${all.text}${/^\s/.test(rest) ? "" : " "}`;
    // without room for its label a picture goes as any other file
    const fits = value.length + text.length <= MOST, others = fits ? all.files : files;
    if (others.length > 0) drafts.write(draftKey, { ...drafts.of(draftKey), text: value, files: [...drafts.of(draftKey).files, ...others] });
    if (!fits) return setRefused(t.tooMuch(MOST));
    if (field.selectionStart === at && field.selectionEnd === at) field.setSelectionRange(from, from);
    if (!text) return;
    // what was chosen after it at the same place comes behind it
    const later = [...places.current].filter((place) => place.at === at);
    replace(from, from, text, all.pictures);
    for (const place of later) place.at = from + text.length;
  };
  // a question takes no files, and they must not go out with the message after it
  const attach = (files: Iterable<File>, made = false): void => {
    if (asked) return setRefused(t.why.question);
    byHand();
    const { fit, large } = fitting([...files]);
    // what this page made itself needs no reading, but stands behind what was chosen before it
    const here = made && !reads;
    if (here) write(box.current!.value, [...drafts.of(draftKey).files, ...fit]);
    else composed(() => {
      const place = { at: box.current!.selectionStart };
      places.current.add(place);
      come(drafts, draftKey, fit, (files) => {
        places.current.delete(place);
        if (!box.current) return false;
        composed(() => now.current.bring(files, place.at));
        return true;
      });
    });
    if (large) setRefused(t.tooLarge(large));
  };
  const put = (text: string, caret = text.length): void => { byHand(); box.current!.value = text; write(text); box.current!.focus(); box.current!.setSelectionRange(caret, caret); setCaret(caret); };
  const choose = ({ words }: Offer): void => {
    if (meant === null) usedAt(address, "composer_slash");
    const text = box.current!.value, { from, to } = word!, before = text.slice(0, from) + words, rest = text.slice(to), whole = `${before}${rest.startsWith(" ") ? "" : " "}${rest}`;
    if (whole.length > MOST) return setRefused(t.tooMuch(MOST));
    put(whole, before.length + 1);
  };

  // as on the card: what was sent just as the question came was not meant for it, nor an answer for what stood here once it went
  const content = asked && askedIn(asked.question), { isMeant, anew } = useMeant(content);
  useLayoutEffect(() => setRefused(null), [content]);
  // the button that somebody pressed goes with its card, and the keyboard falls to the page. Who answered by a key or the mouse goes on here, and by a finger nobody: the phone's own would come up
  const asks = asked?.question.id, before = useRef(asks);
  useLayoutEffect(() => {
    const by = before.current === asks ? undefined : answeredBy(before.current);
    before.current = asks;
    if (front && document.activeElement === document.body && (by === "key" || by === "mouse" || (by === null && typing.matches))) box.current!.focus({ preventScroll: true });
  }, [asks]);
  const range = asked && (asked.question.options.length > 1 ? `1–${asked.question.options.length}` : "1");
  const hint = !asked ? t.messageTo(pane.agent ? shortOf(pane.agent) : t.terminal) : asked.question.options.length === 0 ? t.typeAnswer
    : !asked.question.prose ? asked.question.write ? t.typeAnswer : t.answerAbove : asked.question.many ? asked.question.write ? t.typeNumbersOrWords : t.typeNumbers
    : asked.question.write ? t.typeNumberOrWords(range!) : t.typeNumber(range!);

  const reply = ({ question, answered, answer }: Asked): void => {
    const field = box.current!, names = question.options.map((option) => ({ id: option.id, name: shownName(question, option) })), picked = pickedIn(names, question.many, field.value);
    if ((answered && !isTrouble(answered)) || !field.value.trim()) return;
    // begun before the question came, or put here to be mended: it is a message, and no answer to it
    if (drafts.of(draftKey).to !== question.id) return setRefused(t.why.question);
    // a stray number lets an agent do nothing: only what somebody presses on the card does
    if (!question.prose && (picked || !question.write)) return setRefused(t.allowsNothing);
    // what may be one or another of them is none: the agent gets the words where it takes some
    const ids = picked === "unclear" ? null : picked;
    if (!ids && !question.write) return setRefused(t.chooseFirst(range!));
    answer(ids ?? [], ids ? null : field.value.trim());
    field.value = "";
    write("");
  };

  /** A syllable still being put together goes into the box before `then`; else the keyboard would write it over what comes there, or into the emptied one. */
  const composed = (then: () => void): void => {
    const field = box.current;
    if (!composing.current || !field) return then();
    composing.current = null;
    field.blur();
    // in one go: emptied after the focus, Gboard takes the next word's first letters apart
    then();
    field.focus();
  };
  /**
   * A way around the keyboards of Android, for a text that became a file as it was put in (#8717). Such a keyboard takes it to stand in the box:
   * it hears where the caret is only once that is another place at the end of a frame, and here nothing moved. Samsung's then writes the last
   * word of it anew with the next letter, and leaving the box and coming back does not make it forget. So a blank stands behind the caret until
   * two frames are drawn, or until anything else is done in the box. Neither the draft nor a message ever has it.
   */
  const stir = (): void => {
    settles.current?.();
    const field = box.current!, at = field.selectionStart, over = new AbortController();
    field.setRangeText(" ", at, at, "end");
    const { value } = field, settle = settles.current = (): void => {
      if (over.signal.aborted) return;
      over.abort();
      if (field.value.startsWith(value.slice(0, at + 1))) field.setRangeText("", at, at + 1, "preserve");
      // something that is no key came behind it, and has it in the draft
      if (steps.current.now?.text !== field.value) edited();
    };
    for (const kind of ["beforeinput", "paste", "keydown", "pointerdown", "click"]) field.form!.addEventListener(kind, settle, { capture: true, signal: over.signal });
    requestAnimationFrame(() => requestAnimationFrame(settle));
  };
  useEffect(() => {
    if (lost.length === 0) return;
    // in each window, also one that is not the first and may hear of it late: a syllable that goes on would write what stood here before over what came back
    composed(follows);
    void recovers(lost, composed);
  }, [lost.join()]);
  // words on the card of a question that is gone go into the box, as in today's Ovis
  const card = cardOf(draftKey), begunFor = useSyncExternalStore(drafts.subscribe, () => drafts.of(card).to);
  useEffect(() => {
    if (!live || begunFor === undefined || begunFor === asked?.question.id) return;
    // one that is not drawn for a moment comes back, but the next one has words of its own
    const wait = setTimeout(() => composed(() => {
      const left = drafts.of(card);
      drafts.write(card, { text: "", files: [] });
      // another window may have put them there already
      if (!`\n${drafts.of(draftKey).text}`.endsWith(`\n${left.text}`)) drafts.add(draftKey, left);
    }), asked ? 0 : 1_000);
    return () => clearTimeout(wait);
  }, [live, begunFor, asked?.question.id, card, draftKey]);
  const keeping = useRef(false);
  /** `holds`: it stays in the chat until somebody sends it from there. What Ovis does itself is no message, and is done at once. */
  const submit = (manual = false): void => {
    // what is being held stands in the box until that is done
    if (keeping.current) return;
    if (!isMeant()) return anew();
    const field = box.current!;
    if (composing.current) return composed(() => submit(manual));
    if (asked) return reply(asked);
    const holds = manual || willHold;
    if (drafts.lacks(draftKey)) return setRefused(t.stillLacks);
    const { files, pictures = NO_PICTURES, to } = drafts.of(draftKey), many = files.length + pictures.size + coming.filter(({ failed }) => !failed).length;
    if (!field.value.trim() && many === 0 && carried.length === 0) return;
    // an answer whose question is gone: said once, and then it is a message for whoever sends it again
    if (to !== undefined) { drafts.write(draftKey, { text: field.value, files, pictures }); anew(); return setRefused(t.answerGone); }
    // the choice opens here in place of the program's own; a change that still goes on is no message either
    const part = model.program && many === 0 && /^\/(model|effort)$/i.exec(field.value.trim())?.[1]!.toLowerCase();
    if (part) {
      if (model.changing) return;
      field.value = "";
      write("");
      return model.look(part as Part);
    }
    // that list is Ovis's own: the program's opens in the terminal, and no message goes in until it is closed there
    if (earlier && many === 0 && /^\/resume$/i.test(field.value.trim())) {
      const text = field.value, of = conversation(), keeps = holds ? holdsIn() : undefined;
      if (keeps) keeping.current = true;
      // of a program or a PC that has no such list it goes on as any other
      return void earlier().finally(() => { if (keeps) keeping.current = false; }).then((to) => {
        const here = box.current;
        if (!here || here.value !== text) return;
        if (!to && keeps) return void hold(keeps, !manual, text, [], []);
        if (!to && !stays(of)) return setRefused(t.why.conversation);
        if (!to) sayDraft(text, []);
        here.value = "";
        write("");
        if (to) go(to);
      });
    }
    if (withComments(carried, field.value).length > MOST) return setRefused(t.tooMuch(MOST));
    if (beside(field.value, many)) return;
    pass(draftKey);
    setRefused(null);
    const first = waiting(field.value), of = conversation();
    // pressed once more while its files are read, it does what the first press was for
    if (reads && waits) return;
    const keeps = holds ? holdsIn() : undefined;
    if (reads) return sendOnceRead(drafts, draftKey, () => composed(() => {
      // one that is held waits for its own conversation in the chat
      if (!keeps && !stays(of)) return setRefused(t.why.conversation);
      // a comment that was written since stays for the next message
      const { text, files, pictures } = drafts.of(draftKey), along = waiting(text).filter(({ id }) => first.some((one) => one.id === id));
      if (!text.trim() && files.length === 0 && along.length === 0) return;
      if (keeps) return void hold(keeps, !manual, text, files, along, pictures);
      sayDraft(text, files, pictures, along);
      drafts.put(draftKey, { text: "", files: [] });
    }), holds);
    if (keeps) return void hold(keeps, !manual, field.value, files, first, pictures);
    sayDraft(field.value, files, pictures, first);
    field.value = "";
    write("", []);
  };
  // what goes on in the background is no turn, and nothing here ends it
  const working = pane.status === "working" && !pane.background, { suggestion } = pane;
  const willHold = working && !settings.autoSend && !asked, sendLabel = willHold ? t.holdMessage : t.send;
  /** Asks beside the conversation what begins with `/btw`; Oh My Pi does so itself in its terminal. */
  const asking = useRef(false);
  const beside = (text: string, files: number): boolean => {
    const question = pane.agent?.id !== "omp" && /^\/btw(?:\s+(.*))?$/s.exec(text.trim());
    if (!question || asking.current) return question !== false && question !== null;
    // of the conversation on the screen now, though the part that asks may come later
    const of = conversation();
    asking.current = true;
    useAside.get().then(({ ask }) => {
      const why = ask(draftKey, `${at}/aside`, of, { text, question: question[1] ?? "" }, files, drafts), draft = drafts.of(draftKey);
      if (why) setRefused(why); else if (draft.text === text) drafts.put(draftKey, { ...draft, text: "" });
    }, () => setRefused(t.connection.lost)).finally(() => { asking.current = false; });
    return true;
  };
  const say = (text: string, files: readonly File[], pictures = NO_PICTURES, first = waiting(text), mark?: string): void => {
    // a passage may name a picture of an earlier message by the same number
    const own = numberedBeside({ text: withComments(first, "") }, { text, files, pictures });
    // a comment goes out once, and so does what it goes with, also where nothing was written
    went(draftKey, first, send(withComments(first, own.text), files, own.pictures, mark ?? first[0]?.id));
  };
  /** What stands in the box, by its mark: only for who empties the box then. What leaves it as it is, as a quick reply of the same words, would use up the mark, and the draft would never go. */
  const sayDraft = (text: string, files: readonly File[], pictures = NO_PICTURES, first = waiting(text)): void => {
    const shown = drafts.of(draftKey);
    say(text, files, pictures, first, isSame(shown, { text, files, pictures, to: undefined }) ? shown.mark : undefined);
  };

  /** Its words stay in the box until they are kept. */
  const hold = async (keeps: ReturnType<typeof holdsIn>, automatic: boolean, text: string, files: readonly File[], first: ReturnType<typeof waiting>, pictures = NO_PICTURES): Promise<void> => {
    if (keeping.current) return;
    keeping.current = true;
    const before = drafts.of(draftKey), own = numberedBeside({ text: withComments(first, "") }, { text, files, pictures }), writes = keeps(withComments(first, own.text), files, own.pictures).catch(() => false);
    // what is said meanwhile takes none of them along
    went(draftKey, first, writes);
    const kept = await writes;
    keeping.current = false;
    if (!kept) return setRefused(t.notHeld);
    if (automatic) usedAt(address, "composer_held_followup");
    if (isSame(drafts.of(draftKey), before)) composed(() => drafts.put(draftKey, { text: "", files: [] }));
  };

  const does = working && model.known && nothing ? "stop" : nothing ? "nothing" : "send";
  /** Ends what the agent does now. It is worth nothing later, so without a connection it only says so. */
  const [stopped, setStopped] = useState<string | null>(null), stopping = stopped === t.stopping, turn = useRef(0);
  useEffect(() => { turn.current += 1; setStopped(null); }, [working]);
  const stop = async (): Promise<void> => {
    if (stopping) return;
    const of = turn.current;
    setRefused(null);
    setStopped(t.stopping);
    const request = uuid(), answer = act(`${at}/stop`, { request, conversation: conversation() ?? undefined }).catch(() => navigator.onLine ? { result: "unclear" as const } : null);
    stopsWith(draftKey, request, answer.then((receipt) => receipt?.result === "delivered" && Boolean(receipt.back)));
    const receipt = await answer, back = receipt?.result === "delivered" && receipt.back;
    if (back) composed(() => { turned.current = came.current = performance.now(); returned(back); });
    // it may come when what was to end is over, and another has begun
    if (turn.current === of) setStopped(!receipt ? t.notStopped : receipt.result === "delivered" ? null : isCollie(pane.id) ? t.stopUnheard : t.stopUnclear);
  };

  const did = useRef(does);
  useLayoutEffect(() => {
    const before = did.current;
    did.current = does;
    if (mine.current || before === does) return;
    // an agent begins under a finger only if that was there: who sent with Enter may stop at once
    if (does === "stop" ? before === "send" || performance.now() - pressed.current < WAITS_MS : does === "send" && before === "stop") turned.current = performance.now();
  }, [does]);
  /** Whether a press was meant for what the button does now. Counted from when the finger came down, however late a slow phone tells. */
  const isFor = ({ timeStamp }: { timeStamp: number }): boolean => timeStamp - turned.current >= TWICE_MS;
  /** Where the one button turns into the other under somebody's keys, the box has them. Enter pressed once more was meant for it, and sends nothing. */
  const button = useCallback((one: HTMLElement | null) => () => {
    if (!one?.matches(":focus-visible")) return;
    box.current?.focus({ preventScroll: true });
  }, []);

  /** A double tap sends one of them once, also where another one has come under the finger. */
  const tapped = useRef(0);
  const chip = (text: string): void => {
    if (Date.now() - tapped.current < 1_000) return;
    tapped.current = Date.now();
    if (beside(text, 0)) return;
    if (willHold) {
      // A quick reply is separate from whatever is being written in the field.
      void holdsIn()(text, [], NO_PICTURES).then((ok) => {
        if (!ok) return setRefused(t.notHeld);
        setRefused((error) => error === t.notHeld ? null : error);
        usedAt(address, "composer_held_followup");
      }, () => setRefused(t.notHeld));
    } else say(text, []);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    const sends = event.key === "Enter" && !event.shiftKey && !event.altKey && (settings.enterSends || event.metaKey || event.ctrlKey);
    const holds = isHold(event) && !asked && typing.matches;
    if (composes(event.nativeEvent)) {
      if ((sends || holds) && onceWhole(event.nativeEvent)) event.preventDefault();
      return;
    }
    // WebKit on macOS can undo a picture deletion and all the typing before it in one Command-Z.
    if (event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === "z" && !composing.current && navigator.vendor.startsWith("Apple")) {
      const field = box.current!, next = field.value === steps.current.now?.text ? steps.current.pictureStep(event.shiftKey ? 1 : -1) : undefined;
      if (next !== undefined) {
        event.preventDefault();
        if (next === null) return;
        const change = changeOf(field.value, next.text, Math.max(0, field.selectionStart + next.text.length - field.value.length));
        field.setRangeText(next.text.slice(change.from, change.end), change.from, change.to, "end");
        byHand();
        applyEdit(next.text, next.pictures, field.selectionStart, change);
        return;
      }
    }
    // held, a key does no more than its first press did: Enter that took a command from the list, or Escape that closed it
    if (event.repeat && (sends || holds || event.key === "Escape")) return event.preventDefault();
    if (menu.length > 0) {
      const picks = (event.key === "Tab" && !event.shiftKey) || (event.key === "Enter" && !event.shiftKey && chosen >= 0 && menu[chosen]!.words !== draft.text.slice(word!.from, word!.to));
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (step) setMarked(menu[(Math.max(chosen, step < 0 ? 0 : -1) + step + menu.length) % menu.length]!.words);
      else if (picks) { usedAt(address, "composer_pick"); choose(menu[Math.max(chosen, 0)]!); }
      else if (event.key === "Tab") setClosed(draft.text);
      if (step || picks) return event.preventDefault();
    }
    // the first one closes the list, also one that is not here yet or has nothing
    if (event.key === "Escape" && word) { event.preventDefault(); setClosed(draft.text); return; }
    // with an empty box Escape is nobody's, as before
    if (event.key === "Escape" && working && !nothing) { event.preventDefault(); void stop(); return; }
    const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
    if (plain && (event.key === "Tab" || event.key === "ArrowRight") && suggest()) return event.preventDefault();
    if (!sends && !holds) return;
    event.preventDefault();
    // words that a stop gave back a moment ago were not there for whoever pressed it
    if (event.timeStamp - came.current < TWICE_MS) return;
    byHand();
    submit(holds);
  };
  /** Long text that is put in at once is a file, in place of what was selected; `insert` is the event that brings it. */
  const long = (insert: { preventDefault(): void }, text: string): boolean => {
    const field = box.current!, { selectionStart: from, selectionEnd: to, value } = field;
    if (!settings.longPaste || asked || !text.trim() || (text.length < LONG_SIGNS && text.split(/\r\n?|\n/).length < LONG_LINES)) {
      const over = value.length - (to - from) + text.length - MOST;
      // the browser cuts it, and says nothing
      if (over > 0) setTimeout(() => setRefused(t.cutOff(over)));
      return false;
    }
    insert.preventDefault();
    const others = [...drafts.of(draftKey).files, ...coming.map(({ file }) => file)].filter(({ name }) => PASTED.test(name)).map(({ name }) => Number(/\d+/.exec(name)?.[0] ?? 1));
    const file = new File([text], `pasted-text${others.length > 0 ? `-${Math.max(...others) + 1}` : ""}.txt`, { type: "text/plain" }), large = fitting([file]).large;
    // what is marked goes only for something that comes in its place
    if (to > from && !large) { const [first, end] = wholly(from, to); put(value.slice(0, first) + value.slice(end), first); }
    attach([file], true);
    usedAt(address, "composer_long_paste");
    if (hasAndroidKeys() && !large) composed(stir);
    return true;
  };
  /** Labels that were copied in a box, or cut out of it, come with their pictures. */
  const again = (event: ClipboardEvent): boolean => {
    const it = broughtBy(event.clipboardData);
    if (it === null) return false;
    event.preventDefault();
    if (asked) setRefused(t.why.question); else if (it) { const { selectionStart, selectionEnd } = box.current!; putIn(it, ...wholly(selectionStart, selectionEnd)); } else setRefused(t.notPutIn);
    return true;
  };
  /** Says whether it had room. */
  const putIn = (what: Omit<Taken, "id">, from: number, to: number): boolean => {
    const { value } = box.current!, first = value.slice(0, from), last = value.slice(to), { before, text, after, pictures } = between(first, last, drafts.of(draftKey).pictures ?? NO_PICTURES, what);
    if (before.length + text.length + after.length > MOST) { setRefused(t.tooMuch(MOST)); return false; }
    byHand();
    const end = before.length + text.length, was = labelsIn(`${first}\0${last}`), are = labelsIn(`${before}\0${after}`);
    const moved = [...places.current].map((place) => {
      const isBehind = place.at > to || (place.at === to && to > from), at = isBehind ? from + 1 + place.at - to : Math.min(place.at, from);
      // a number may have another length now
      const grown = was.reduce((sum, label, i) => label.to <= at ? sum + are[i]!.to - are[i]!.from - label.to + label.from : sum, 0);
      return [place, at + grown + (isBehind ? text.length - 1 : 0)] as const;
    });
    if (before === first && after === last) replace(from, to, text, pictures);
    else {
      // those that were there have other numbers now
      replace(0, value.length, before + text + after, pictures);
      box.current!.setSelectionRange(end, end);
    }
    for (const [place, at] of moved) place.at = at;
    return true;
  };
  /** Whether the pane is still in the conversation `of`, in which somebody pressed Send. One that nobody knew then may be known by now. */
  const stays = (of: string | null): boolean => of === null || conversation() === of;
  /** What the agent suggests to say next goes into the box, where that has nothing of its own. False where there is none to take. */
  const suggest = (): boolean => { if (!suggestion || !empty || asked || box.current!.value !== "") return false; put(suggestion); usedAt(address, "composer_take_suggestion"); return true; };
  /** As they are now, for what comes later. */
  const now = useRef({ bring, suggest });
  useLayoutEffect(() => { now.current = { bring, suggest }; });
  useEffect(() => swipeTakes(box.current!, () => { if (!composing.current) now.current.suggest(); }), []);
  /** A key that takes away a part of a label takes all of it, with the blank behind it that came with it. */
  const takes = (event: InputEvent): void => {
    const { selectionStart: start, selectionEnd: end } = box.current!, back = event.inputType === "deleteContentBackward";
    if ((!back && event.inputType !== "deleteContentForward") || !event.cancelable || event.isComposing) return;
    const label = start !== end ? undefined : labels().find(({ from, to }) => back ? to === start || (to === start - 1 && box.current!.value[to] === " ") : from === start), [from, to] = label ? [label.from, back ? start : label.to] : wholly(start, end);
    if (!label && from === start && to === end) return;
    event.preventDefault();
    replace(from, to, "");
  };
  // the keyboard of a phone puts in what it kept as if it was typed
  useEffect(() => {
    const field = box.current!, typed = (event: InputEvent): void => { if (making.current) return; /* a keyboard that writes a word anew marks all of it for that */ held.current = event.isComposing || event.inputType.includes("Composition") ? null : { from: field.selectionStart, to: field.selectionEnd }; takes(event); if (event.inputType === "insertText" && event.cancelable && !event.isComposing && event.data && event.data.length > 1) long(event, event.data); };
    field.addEventListener("beforeinput", typed);
    return () => field.removeEventListener("beforeinput", typed);
  });
  const onPaste = (event: ClipboardEvent): void => {
    const files = event.clipboardData.files, text = event.clipboardData.getData("text/plain");
    const { selectionStart: from, selectionEnd: to, value } = box.current!;
    if (again(event) || long(event, text)) return;
    // the same words in place of themselves are a change of which no browser tells: the labels are words from now on
    if (from < to && text.replace(/\r\n?/g, "\n") === value.slice(from, to)) {
      event.preventDefault();
      box.current!.setSelectionRange(to, to);
      held.current = { from, to };
      return edited();
    }
    // labels in words from elsewhere are of other pictures than those here
    if (!asked && labelsIn(text).some(({ n }) => pictures.has(n))) { event.preventDefault(); return void putIn({ text: text.replace(/\r\n?/g, "\n"), pictures: NO_PICTURES }, ...wholly(from, to)); }
    // text that also comes as a picture of itself, as from a spreadsheet, is text
    if (files.length === 0 || text) return;
    event.preventDefault();
    usedAt(address, "composer_paste_file");
    attach(files);
  };
  const onCopy = (event: ClipboardEvent): void => {
    const { selectionStart: start, selectionEnd: end, value } = box.current!, [from, to] = wholly(start, end), text = value.slice(from, to), along = standing(text, pictures);
    if (start === end || along.size === 0) return;
    event.preventDefault();
    take("copied", event.clipboardData, text, along);
    if (event.type === "cut") replace(from, to, "");
  };
  const onDragStart = (event: DragEvent): void => {
    const { selectionStart, selectionEnd, value } = box.current!, [from, to] = wholly(selectionStart, selectionEnd), text = value.slice(from, to), along = standing(text, pictures);
    // a browser has taken up what was marked by now: with a part of a label it lets go, and the next time it has the whole
    if (from < selectionStart || to > selectionEnd) { event.preventDefault(); box.current!.setSelectionRange(from, to); } else if (along.size > 0) take("dragged", event.dataTransfer, text, along);
  };
  /** A caret that comes into a label goes on over it, and one that is set there to its nearer end. */
  const onSelect = (): void => {
    const field = box.current!, { selectionStart: at, selectionEnd } = field, before = last.current;
    const label = at === selectionEnd && !composing.current ? labels().find(({ from, to }) => from < at && at < to) : undefined;
    const to = !label ? at : before <= label.from ? label.to : before >= label.to || at - label.from < label.to - at ? label.from : label.to;
    if (label) field.setSelectionRange(to, to);
    last.current = to;
    setCaret(to);
  };
  /** The text of a file that was made of a paste, at the caret after all. */
  const unfold = async (file: File): Promise<void> => {
    const text = await file.text();
    settles.current?.();
    const field = box.current!, { files } = drafts.of(draftKey);
    if (!files.includes(file)) return;
    if (field.value.length - (field.selectionEnd - field.selectionStart) + text.length > MOST) return setRefused(t.tooMuch(MOST));
    const from = field.selectionStart, before = field.value.slice(0, from) + text, rest = field.value.slice(field.selectionEnd);
    put(before + rest, before.length);
    write(field.value, files.filter((other) => other !== file));
  };
  const onDrag = (event: DragEvent): void => {
    event.preventDefault();
    setDragged(event.type === "dragover" && !asked && event.dataTransfer.types.includes("Files"));
  };
  const onDrop = (event: DragEvent): void => {
    setDragged(false);
    const it = broughtBy(event.dataTransfer);
    // the browser puts the words in right after this
    moving = it?.pictures ?? NO_PICTURES;
    if (it === undefined || (it && asked)) {
      event.preventDefault();
      // it stays where it was
      event.dataTransfer.dropEffect = "none";
      return setRefused(asked ? t.why.question : t.notPutIn);
    }
    if (event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    usedAt(address, "composer_drop_file");
    attach(event.dataTransfer.files);
  };

  const all = useMemo(() => [...pictures.values(), ...draft.files], [pictures, draft.files]);
  // many files keep to one row, or to a part of the window and of a low pane, so that the way to send stays in sight. What came last is seen, also once all are read and wider with their pictures
  const fileRow = useRef<HTMLUListElement>(null), attached = pictures.size + draft.files.length + coming.length, had = useRef(Infinity);
  useEffect(() => { if (attached >= had.current) fileRow.current?.lastElementChild?.scrollIntoView({ block: "nearest", inline: "nearest" }); had.current = attached; }, [attached, reads]);

  useOffers();
  const replies = unsaid || !settings.showsReplies ? [] : settings.quickReplies ?? t.quickReplies, left = MOST - withComments(carried, draft.text).length;
  const suggested = settings.suggests && empty && !reads ? suggestion : undefined, offers = !asked && (suggested || replies.length > 0), trouble = refused ?? (stopping ? null : stopped) ?? (model.open ? null : model.trouble) ?? lacks;
  const chips = "flex h-8.5 max-w-[80vw] flex-none items-center gap-1.5 truncate rounded-full border border-line bg-raised px-3 text-sm text-text hover:bg-hover touch:h-12";
  return (
    <div className={`composer relative mx-auto w-full max-w-[calc(var(--chat-width)+1.5rem)] ${attached > 0 ? "flex min-h-0 flex-col" : "flex-none"} px-safe-3 max-wide:pb-safe ${asked || offers || comments.length > 0 || trouble || model.trouble ? "" : OVER}`} onDragOver={onDrag} onDragLeave={onDrag} onDrop={onDrop}
      // held on a button, Enter would press it again and again
      onKeyDown={(event) => { if (event.repeat && event.key === "Enter" && event.target instanceof HTMLButtonElement) event.preventDefault(); }}>
      {offers && <div className="flex gap-2 overflow-x-auto px-1 pb-2 [scrollbar-width:none]">
        {suggested && <button type="button" {...use("composer_suggestion")} className={chips} onClick={() => put(suggested)}><ChevronsRight size={14} className="flex-none text-accent" /><span className="truncate">{suggested}</span></button>}
        {replies.map((text, i) => <button key={i} type="button" {...use("composer_quick_reply")} className={chips} onClick={() => chip(text)}>{text}</button>)}
      </div>}
      {many > 0 && old && <old.Left many={many} look={() => askUnsent(draftKey)} />}
      {comments.length > 0 && passage && <div className="px-1 pb-2"><passage.Comments chat={draftKey} comments={comments} wait={carried.length === 0} /></div>}
      {trouble && <p className="px-3 pb-2 text-xs text-notice" role="alert">{trouble}</p>}
      {aside && <aside.Sides chat={draftKey} drafts={drafts} />}
      <form className={`relative mb-4 ${menu.length > 0 || unknown ? "z-20" : ""} ${attached > 0 ? "flex min-h-0 flex-col" : ""} rounded-2xl border ${dragged ? "border-accent [box-shadow:0_0_0_2px_var(--accent)]" : "border-line-strong shadow-card focus-within:border-accent focus-within:[box-shadow:var(--shadow-card),0_0_0_3px_var(--accent-soft)]"} bg-box ${asked ? "" : GLASS}`} onSubmit={(event) => { event.preventDefault(); submit(); }} onClick={(event) => { if (event.target === event.currentTarget) box.current!.focus(); }}>
        {/* over the quick replies, which stay */}
        {menu.length > 0 && <div className="absolute inset-x-0 bottom-full z-20 mb-1 overflow-hidden rounded-xl border border-hair-strong bg-pop shadow-menu">
          <div className="flex items-center justify-between pt-1 pr-1 pl-4 text-xs text-dim"><span id="commands-are">{[named.length > 0 && t.commandList, menu.length > named.length && t.fileList].filter(Boolean).join(" · ")}</span><button type="button" className={TOOL} aria-label={t.closeList} title={t.closeList} onMouseDown={(event) => event.preventDefault()} onClick={() => setClosed(draft.text)}><X size={14} /></button></div>
          <ul className="max-h-[40vh] overflow-y-auto overscroll-contain p-1 pt-0" role="listbox" id="commands" aria-labelledby="commands-are">{menu.map((offer, i) => (
            <li key={offer.words} role="option" aria-selected={i === chosen} ref={i === Math.max(chosen, 0) ? (row) => row?.scrollIntoView({ block: "nearest" }) : undefined} {...use("composer_pick")}
              className="flex min-h-8.5 cursor-pointer items-center gap-x-3 rounded-lg px-3 aria-selected:bg-hover touch:min-h-11 max-wide:flex-wrap max-wide:content-center max-wide:py-1.5"
              onMouseDown={(event) => event.preventDefault()} onClick={() => choose(offer)}><b className="max-w-full flex-none truncate text-sm font-medium text-strong touch:text-lg wide:min-w-[min(12em,38%)]">{offer.file && <><Kind of={offer.file} /> </>}{offer.name}</b><span className="truncate text-xs text-dim max-wide:basis-full touch:text-base">{offer.about}</span></li>
          ))}</ul></div>}
        {/* it is there before its words are, or nobody hears them */}
        <p className={unknown ? "absolute inset-x-0 bottom-full z-20 mb-1 rounded-xl border border-hair-strong bg-pop px-3 py-2 text-xs text-dim shadow-menu" : "sr-only"} role="status">{unknown && t.noCommand}</p>
        {attached > 0 && <ul ref={fileRow} className="flex max-h-[30vh] min-h-13 flex-wrap gap-1.5 overflow-y-auto px-3 pt-3 pb-1 [scrollbar-width:thin] touch:max-h-none touch:flex-none touch:flex-nowrap touch:overflow-x-auto touch:overscroll-x-contain touch:[scrollbar-width:none]">{[...Array.from(pictures, ([n, file]) => ({ n, file })), ...draft.files.map((file) => ({ n: null, file }))].map(({ n, file }, i) => <li key={n === null ? `file ${i - pictures.size}` : n} className="flex max-w-full items-center gap-1.5 rounded-md bg-hover pl-2 text-xs touch:max-w-[75%] touch:flex-none touch:only:max-w-full">{!isPicture(file) ? <FileIcon size={14} className="flex-none text-dim" /> : shots ? <shots.Thumb file={file} /> : /* as wide as it will be */ <i className="-ml-1 size-8 flex-none" />}{n !== null && <b className="flex-none font-medium text-strong">{labelOf(n)}</b>}<span className="truncate">{file.name}</span>
          {PASTED.test(file.name) && <button type="button" {...use("composer_unfold_file")} className="min-h-8 flex-none rounded-sm px-1 text-accent touch:min-h-10" aria-label={`${t.asText}: ${file.name}`} onClick={() => void unfold(file)}>{t.asText}</button>}
          <button type="button" {...use("composer_remove_file")} className="grid size-8 flex-none place-items-center text-dim touch:size-10" aria-label={t.removeFile(file.name)} onClick={() => { byHand(); if (n === null) write(box.current!.value, draft.files.filter((other) => other !== file)); else composed(() => takeOut(n)); }}><X size={14} /></button></li>)}
          {coming.map(({ file, read, failed }, i) => <li key={`coming ${i}`} className="flex max-w-full items-center gap-1.5 rounded-md bg-hover pl-2 text-xs touch:max-w-[75%] touch:flex-none touch:only:max-w-full">{read || failed ? <FileIcon size={14} className={`flex-none ${failed ? "text-blocked" : "text-dim"}`} /> : <LoaderCircle size={14} className="flex-none animate-spin text-dim" />}<span className="truncate">{file.name}</span>
            <button type="button" {...use("composer_remove_file")} className="grid size-8 flex-none place-items-center text-dim touch:size-10" aria-label={t.removeFile(file.name)} onClick={() => { byHand(); drop(draftKey, file); }}><X size={14} /></button></li>)}</ul>}
        <p className="px-3 text-xs text-dim not-empty:pt-2" role="status">{waits ? waits === "held" ? t.heldOnceRead : t.goesOnceRead : unread.length > 0 && t.unread(unread.map(({ file }) => file.name).join(", "))}</p>
        {shots && <shots.Unchanged files={all} />}
        <textarea ref={box} rows={1} maxLength={MOST} placeholder={suggestion && empty && !asked ? suggestion : hint} aria-label={hint} className="block max-h-[40vh] min-h-11 w-full resize-none overflow-x-hidden bg-transparent px-4 pt-4 pb-1 text-[length:max(11px,var(--chat-size))]/normal text-strong outline-none [field-sizing:content] touch:px-3 touch:pt-3 touch:pb-0 touch:text-[length:max(16px,var(--chat-size))]"
          enterKeyHint={settings.enterSends ? "send" : "enter"} autoCapitalize="sentences" role="combobox" aria-expanded={menu.length > 0} aria-controls="commands"
          onChange={(event) => { byHand(); edited((event.nativeEvent as InputEvent).inputType); }} onSelect={onSelect} onKeyDown={onKeyDown} onDragStart={onDragStart} onCopy={onCopy} onCut={onCopy} onPaste={onPaste}
          onCompositionStart={() => { composing.current = Symbol(); }} onCompositionEnd={() => { composing.current = null; }} />
        <div className="@container flex flex-none items-center gap-2 px-2.5 pt-1.5 pb-2 touch:gap-1 touch:px-1 touch:pt-1.5">
          <button type="button" {...use("composer_attach")} className="grid size-8.5 flex-none place-items-center rounded-full text-dim hover:bg-hover touch:size-11" aria-label={t.attach} disabled={asked !== undefined} onClick={() => picker.current!.click()}><Plus size={18} /></button>
          <input ref={picker} type="file" multiple hidden onChange={(event) => { attach(event.target.files ?? []); event.target.value = ""; }} />
          {/* a narrow box has no place for it beside the words of the message */}
          {going && pane.agent && <span className={left > FEW_LEFT ? "contents" : "hidden @min-[28rem]:contents"}><going.Going address={address} pane={pane} seen={seen} live={live} /></span>}
          <span className="min-w-0 truncate text-xs text-dim empty:sr-only" role="status">{left > FEW_LEFT ? null : left > 0 ? t.signsLeft(left) : t.noneLeft(MOST)}</span>
          {/* the free room, which is all these words may have, so that nothing moves for them */}
          <span className="min-w-0 flex-1 truncate text-right text-xs text-dim"><span className="@max-[32rem]:sr-only" role="status">{stopping && stopped}</span></span>
          {allows && pane.allows && <allows.AllowsPill address={address} pane={pane.id} allows={pane.allows} />}
          <ModelPill control={model} pane={pane} />
          {/* one of the two, as in today's box: with something written Escape still stops */}
          {does === "stop" ? <button key="stop" ref={button} type="button" {...shows("composer_stop")} className={ROUND} aria-label={t.stop} title={t.stop} aria-disabled={stopping} onMouseDown={(event) => event.preventDefault()} onClick={(event) => { if (isFor(event)) void stop(); }}><i>{stopping ? <LoaderCircle size={16} className="animate-spin" /> : <Square size={16} />}</i></button>
            : <button key="send" ref={button} type="submit" className={ROUND} aria-label={sendLabel} title={sendLabel} aria-disabled={nothing} onMouseDown={(event) => event.preventDefault()} onClick={(event) => { mine.current = false; pressed.current = event.timeStamp; if (!isFor(event)) event.preventDefault(); }}><i>{willHold ? <Pause size={16} /> : <ArrowUp size={16} />}</i></button>}
        </div>
      </form>
    </div>
  );
}
