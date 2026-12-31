import type { Agent, Asked, Screen } from "../agents/agent.ts";
import { agentOf, sameQuestion } from "../agents/index.ts";
import { type Cell, cells, UNREADABLE } from "../agents/screen.ts";
import type { Question, Status } from "../wire/v1.ts";
import type { Chats } from "./chats.ts";
import type { Runtime, State } from "./runtime.ts";

/** One look at a pane with an agent: all of it from one moment. */
export interface Look {
  state: State;
  agent: Agent | undefined;
  screen: Screen;
  /** The runtime calls it blocked, and its dialog may be drawn at any moment, or has just gone: nothing is typed now. */
  early?: boolean;
  /** What it asks; without options and `write` where Ovis cannot read that, with its `screen` for whoever answers by its keys. */
  question: Question | null;
}

const isUnread = ({ options, write }: Asked): boolean => options.length === 0 && !write;
/** What it does by its own prompt, where the runtime does not know that. */
function known(state: State, agent: Agent | undefined, screen: Screen): State {
  const does = state.status === "unknown" ? agent?.activity?.(screen) : null;
  return does ? { ...state, status: does.working ? "working" : "idle" } : state;
}

/** herdr does not know every dialog, and calls an agent now one and now the other of these while it waits in one. */
const OVERLOOKED: ReadonlySet<Status> = new Set(["idle", "unknown"]);
/** After longer without a look the agent may have worked and asked the like of it again. The list looks each second at one that asks. */
const UNSEEN_MS = 3_000;
/** So long an agent may be called blocked though no dialog is drawn yet, or none any more. */
const EARLY_MS = 3_000;
/** All of a mark but the time of the last change: another terminal, or another turn where the runtime counts them, asks anew. */
const placeOf = (mark: string): string => mark.slice(0, mark.lastIndexOf("."));
const terminalOf = (mark: string): string => mark.split(".")[0]!;
/**
 * Whether the same question may stand there still when the runtime says something else of its agent. It calls that blocked
 * a moment after the dialog came up, by which herdr-core counts the turn as over. herdr calls Claude done at a question with
 * boxes to tick, and in the line for own words of any: where a change of the status tells nothing, that does not count (`any`).
 */
const goesOn = (was: Pick<State, "status" | "mark">, now: State, any: boolean): boolean => any ? terminalOf(was.mark) === terminalOf(now.mark) : now.status === "blocked"
  ? (was.status === "working" || was.status === "unknown") && terminalOf(was.mark) === terminalOf(now.mark)
  : OVERLOOKED.has(was.status) && OVERLOOKED.has(now.status) && placeOf(was.mark) === placeOf(now.mark);

/** Whether two questions read the same: one asked again, or still the same one. */
export const alike = (one: Question, other: Question): boolean => (one.place ?? other.place) === (other.place ?? one.place) &&
  JSON.stringify([one.text, one.about, one.command, one.options]) === JSON.stringify([other.text, other.about, other.command, other.options]);

/** What stands around a dialog and is no word of it: the sides of a box, and a row that is only a line. */
const SIDES = /^\s*[│┃]|[│┃]\s*$/g, LINE = /^[\s\u2500-\u257f▔▁-]*$/;
/**
 * What a program draws anew while it waits, though nobody did anything: a sign that turns, also omp's and Claude's before their
 * time, the dot that blinks before what Codex and Claude do, and how many tokens went. Elsewhere such a sign may mark a chosen row.
 */
const TURNS = /[\u2800-\u28ff\u{1f311}-\u{1f318}]|[·*✢✳✶✻✽](?= \S.*… \(\d)|[-/\\|](?= \d+[hms]\b)|[•◦](?= Working \()|(?<=\t)[● ](?= \S.*\n\t +⎿)|[⇣⇡↑↓] ?\d[\d.,]*[kKmM]?/gu;
/** A time of day, or one that something takes; and it in seconds. */
const TIME = / *(?<![\w.:])(?:\d+(?::\d\d){1,2}|(?:\d+h ?)?(?:\d+m ?)?\d+(?:\.\d+)? ?s(?:ec(?:ond)?s?)?)\b/g;
const secondsOf = (time: string): number => time.match(/\d+(?:\.\d+)?/g)!.reduce((sum, part) => sum * 60 + Number(part), 0);
/** So much more than the time between two looks a clock may have gone on, and of a long time only so much counts. */
const CLOCK_S = 2, LONG_S = 15;
/** What of a screen counts, as it was at a look: `times` go on by themselves, but by no more than the time that passed. */
interface Drawn { like: string; times: number[]; at: number }
/** It is the same question wherever its pointer stands, whatever is chosen, however long it still waits, and however much of its heading a narrow pane shows. */
const PASSING = { back: undefined, given: undefined, left: undefined, topic: undefined, optional: undefined };
/** `words` without what goes on by itself; the times in them go to `times`. */
const still = (words: string, times: number[]): string => words.replace(TURNS, "~").replace(TIME, (time) => { times.push(secondsOf(time)); return "~"; });
/** The same of a question, whose command counts to the letter. Where that is not told apart from the rest, a time may be one of its words: `goesOnly` is for others. */
function saidIn(asked: Asked): Drawn {
  const times: number[] = [];
  return { like: JSON.stringify({ ...asked, ...PASSING }, (name, value) => typeof value === "string" && name !== "command" ? still(value, times) : value), times, at: Date.now() };
}
const goesOnly = (before: Drawn, now: Drawn): boolean => before.like === now.like && now.times.every((time, i) => Math.abs(time - before.times[i]!) <= Math.min((now.at - before.at) / 1000, LONG_S) + CLOCK_S);
/** Neighbours on one background. A blank cell alone is where one writes, and may blink. */
const runsOf = (row: readonly Cell[]): { ground: string; text: string }[] => row.reduce<{ ground: string; text: string }[]>((runs, { char, inverse, back }, at) => {
  const last = runs.at(-1), ground = inverse ? "inverse" : back, next = row[at + 1];
  if (last && (last.ground === ground || (char === " " && (!next || (next.inverse ? "inverse" : next.back) === last.ground)))) last.text += char; else runs.push({ ground, text: char });
  return runs;
}, []);
/**
 * A screen for a card that has none of its colours and may be narrower. What the keys are on may stand out by its background
 * alone: where one place only has a background of its own, it gets a mark.
 */
function drawn(screen: Screen): Drawn & { text: string } {
  const all = screen.split(/\r?\n/).map((line) => runsOf(cells(line))), places = new Map<string, number>();
  for (const { ground } of all.flat()) places.set(ground, (places.get(ground) ?? 0) + 1);
  const own = all.flat().filter(({ ground, text }) => ground && places.get(ground) === 1 && /^ *(?:[[(<] ?)?[\p{L}\p{N}]{2}/u.test(text));
  const rows = all.map((runs) => {
    const row = runs.map((run) => own.length === 1 && run === own[0] ? run.text.replace(/^( *) |^/, "$1▸") : run.text).join("").replace(SIDES, "").trimEnd();
    return LINE.test(row) ? "" : row;
  });
  const kept = rows.filter((row, at) => row || rows[at - 1]), indent = Math.min(...kept.filter(Boolean).map((row) => row.search(/\S/))), times: number[] = [];
  const like = still(all.map((runs) => runs.map(({ ground, text }) => `${ground}\t${text}`).join("\t").trimEnd()).join("\n"), times).replace(/ +/g, " ");
  return { text: kept.map((row) => row.slice(indent)).join("\n").trimEnd(), like, times, at: Date.now() };
}

/** For so many questions it is remembered what became of them. */
const KEPT = 1_000;
function keep<T>(map: Map<string, T>, id: string, value: T): void {
  map.set(id, value);
  if (map.size > KEPT) map.delete(map.keys().next().value!);
}

/**
 * The questions on the screens of the agents. A question's id says which time it was asked: it is made of the runtime's
 * mark, which moves on with every change of the status, and of what the dialog says. So the same dialog asked again is
 * another question, and a question keeps its id when Ovis starts again. One seen before the runtime told of it, or that it
 * overlooks, keeps the mark it was first seen with, as long as this Ovis runs and somebody looks.
 */
export class Questions {
  /** How often an answer was handed in to a dialog that looks like this one and has this mark: what stands there then is another question. */
  #answered = new Map<string, number>();
  /** When each was seen here first. */
  #seen = new Map<string, number>();
  /** By pane, the dialog of the last look, how it was first seen, what the runtime said, until when it is the same one under another mark, and its `id` for whoever may answer it. */
  #last = new Map<string, { mark: string; first: Pick<State, "mark" | "since">; ends: number | undefined; asked: Asked; said: Drawn; status: Status; until: number; id?: string }>();
  /** By pane, the screen of a dialog that nobody can read, as it was first seen. */
  #screens = new Map<string, { question: string; last: Drawn; screen: NonNullable<Question["screen"]> }>();

  /** The panes where keys go in for an answer in own words, or in the place of such, and it is not handed in yet. */
  readonly writing = new Set<string>();

  /** By pane, the mark with which it is called blocked while its line for messages is there, and since when. */
  #bare = new Map<string, { mark: string; at: number }>();

  constructor(private readonly runtime: Runtime, private readonly chats: Chats) {}

  /** null for a pane without an agent. Fails where the status never rests long enough to read a screen. */
  async look(pane: string): Promise<Look | null> {
    for (let tries = 0; tries < 10; tries++) {
      const state = await this.runtime.state(pane);
      if (!state) return null;
      let screen = await this.runtime.screen(pane);
      const agent = agentOf(state.agent), shown = agent?.question?.(screen), last = this.#last.get(pane);
      // no answer to a question in the agent's own words allows anything: for herdr one that reads the same may have it, unless it had one. One that nobody can read may be to allow
      // something, and the next one look the same: herdr calls its agent blocked at both
      const any = this.writing.has(pane) || (this.runtime.kind === "herdr" && last?.id !== undefined && state.status !== "working" && (last.asked.prose === true || (isUnread(last.asked) && !(last.status === "blocked" && state.status === "blocked"))));
      const stands = last && (last.mark === state.mark || (Date.now() < last.until && goesOn(last, state, any)));
      // what its pointer has left a program may cut short: that is still the question of the last look, whole as it was
      const said = shown && saidIn(shown), same = shown && said && stands && (shown.cut || !last.asked.cut) && (sameQuestion(last.asked, shown) || (shown.command !== undefined && goesOnly(last.said, said))), told = same ? { ...last.asked, back: shown.back, given: shown.given, left: shown.left } : shown;
      let whole: { text: string; changed: boolean } | null = null;
      if (told && (told.cut || told.plan)) {
        whole = await this.chats.whole(pane, told.about ?? "", told.plan).catch(() => null);
        // that takes long enough for another question to come up, or for somebody to move in this one
        screen = await this.runtime.screen(pane);
        if (JSON.stringify({ ...agent?.question?.(screen), left: null }) !== JSON.stringify({ ...shown, left: null })) continue;
      }
      // the status changed meanwhile: this screen may show the question before or after
      if ((await this.runtime.state(pane))?.mark !== state.mark) continue;
      const first = same ? last.first : { mark: state.mark, since: state.status === "blocked" && !state.otherwise ? state.since : null }, kept = this.#last.get(pane);
      const ends = !shown || shown.left === undefined ? undefined : same && shown.left <= (last.asked.left ?? 0) ? last.ends : Date.now() + shown.left * 1_000;
      if (told && said) keep(this.#last, pane, { mark: state.mark, first, ends, asked: told, said, status: state.status, until: Date.now() + UNSEEN_MS });
      // what comes after a moment without one may be asked anew
      else if (kept) kept.until = 0;
      // no dialog that is drawn leaves the line for messages there
      const blocked = state.status === "blocked", line = blocked && told !== false && !told && Boolean(agent?.input?.(screen)), early = this.#isEarly(pane, line && !state.otherwise ? state.mark : null);
      const read = told ?? (blocked && !early && !(line && state.otherwise) ? UNREADABLE : null);
      // it is called blocked also for a question that it goes on without
      if (!read) return { state: blocked ? { ...state, status: state.otherwise ?? "working" } : known(state, agent, screen), agent, screen, early, question: null };
      // where the line for messages is there all the same, a key would go into that: no `screen`
      // nobody may answer the whole who saw only a part of it, or another whole. A plan is the same one as the terminal draws it, until somebody changes its file
      const { cut, plan, left: _left, writing: _writing, ...asked } = read, question = this.#question(pane, { ...first, ends }, whole && (cut || whole.changed) ? { ...asked, about: whole.text } : asked), shows = this.#last.get(pane);
      if (told && shows) shows.id = question.id;
      return { state, agent, screen, question: isUnread(read) || (cut && !whole) ? { ...question, ...UNREADABLE, ...line ? {} : { screen: this.#screen(pane, question.id, screen) } } : plan && whole ? { ...question, about: whole.text, plan } : question };
    }
    throw new Error(`The status of ${pane} does not rest`);
  }

  /**
   * The same, but given a moment while the screen and the status do not agree: programs tell and draw one a little after
   * the other. `known`: nothing asked there at the last look either, though the runtime called it blocked.
   */
  async settled(pane: string, known = false): Promise<Look | null> {
    for (let looks = 1; ; looks++) {
      const look = await this.look(pane);
      if (!look?.agent?.question || looks === 5) return look;
      const { question, state: { status } } = look;
      // no question is believed at the second look: a program that draws itself anew shows none for a moment
      if (question ? (status === "blocked" || status === "unknown") && !isUnread(question) : looks > 1 && (known || !look.early)) return look;
      await Bun.sleep(100);
    }
  }

  /** For how long it has been on the screen, as far as anybody looked. */
  shownFor(id: string): number {
    return Date.now() - (this.#seen.get(id) ?? Infinity);
  }

  /** An answer to `id` was handed in: from now on what stands there is another question, whose id this answers. */
  hand(id: string): string {
    for (const last of this.#last.values()) if (last.id === id) delete last.id;
    const [like] = id.split("~") as [string];
    const times = (this.#answered.get(like) ?? 0) + 1;
    keep(this.#answered, like, times);
    return `${like}~${times}`;
  }

  #screen(pane: string, question: string, screen: Screen): NonNullable<Question["screen"]> {
    const { text, ...last } = drawn(screen), before = this.#screens.get(pane);
    // never one that was there before: what was pressed for that was pressed for another moment
    const now = before?.question === question && goesOnly(before.last, last) ? before.screen : { id: crypto.randomUUID(), text };
    keep(this.#screens, pane, { question, last, screen: now });
    return now;
  }

  /** A key went into its dialog, and no other screen came of it yet: a second one is for whoever looks at it anew. */
  keyed(pane: string): void { this.#screens.delete(pane); }

  /** `mark`: that of an agent called blocked while its line for messages is there. */
  #isEarly(pane: string, mark: string | null): boolean {
    if (mark === null) return this.#bare.delete(pane), false;
    if (this.#bare.get(pane)?.mark !== mark) keep(this.#bare, pane, { mark, at: Date.now() });
    return Date.now() - this.#bare.get(pane)!.at < EARLY_MS;
  }

  #question(pane: string, { mark, since, ends }: Pick<State, "mark" | "since"> & { ends: number | undefined }, asked: Asked): Question {
    const like = Bun.hash(JSON.stringify([pane, mark, { ...asked, ...PASSING }])).toString(36);
    const times = this.#answered.get(like);
    const id = times ? `${like}~${times}` : like;
    if (!this.#seen.has(id)) keep(this.#seen, id, Date.now());
    return { kind: "question", id, pane, asked: since ?? this.#seen.get(id)!, ...asked, ...ends !== undefined && { ends } };
  }
}
