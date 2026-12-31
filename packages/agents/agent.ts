import type { Ours } from "../wire/ours.ts";
import type { Answer, Commands, Detail, Entry, Limit, Page, Question, Runs, Sides, Task } from "../wire/v1.ts";
import type { ModelChoice } from "./models.ts";
import type { Work } from "./work.ts";

/** `Agent.names` of one that takes in what stands behind an `@`: in quotes where the path would seem to end earlier, and without it where it would so in quotes too, or be taken for one with the number of a line. */
export const behindAt = (path: string): string => /"|#L\d/.test(path) ? path : /[\s@]|\W$/.test(path) ? `@"${path}"` : `@${path}`;

/** What one option of a command takes, each with its words. */
export const option = (name: string, ...values: string[]): Readonly<Record<string, readonly string[]>> => Object.fromEntries(values.map((value) => [value, [name, value]]));

/**
 * All that is known about one agent program lives in its folder here, and nowhere else. The rest of next/ asks through
 * this shape, and does without what an agent leaves out: its terminal's text is the chat, and a question is answered in
 * the terminal. Everything here only reads. Who reads the terminal, and who types into it, is the server.
 */
export type Agent = Known & Line;
/** What the line tells that an agent takes messages in: each that says whether something stands there says what, too. A message gets its Enter only where it is known again. */
type Line = { input?: undefined; typed?: undefined; written?: undefined; mayHide?: undefined } | {
  /**
   * What it holds now: nothing (its own grey words are nothing), or something typed. null where that cannot be told, or the line
   * is not on the screen: nothing may be typed then. Without this function nobody knows, and a message is typed without a look.
   */
  input(screen: Screen): "empty" | "draft" | null;
  /**
   * What stands there row by row, as far as it is in sight, without the list of commands that may be open meanwhile: to know words
   * again that were just typed, and to take none there for the conversation's. A long paste reads `[paste #1 +30 lines]`, whatever its sign.
   * It is asked of the rows that a terminal has stored too, which have no colours.
   */
  typed(screen: Screen): string | null;
  /**
   * All that stands there, without the sign before it; null where it is not on the screen, has more rows than are in sight, or takes an answer.
   * Ctrl+U takes out what stands before its cursor and Ctrl+K what stands behind it, a row for one or two of either: only where somebody has tried that.
   */
  written?(screen: Screen): string | null;
  /** Nobody has seen its line with more rows than it has room for: it may show their end alone then, and `written` does not tell. */
  mayHide?: true;
};
interface Known {
  /** The folder's name, which the protocol carries. */
  id: string;
  /** What a person reads. */
  name: string;
  /** The names herdr, herdr-core and the Herdr app have for it, and it for itself, where they differ from `id`. */
  reportedAs?: readonly string[];
  /** The path of its program or script (`commandIn`), where an install gives that file none of these names. */
  program?: RegExp;
  /** Whether this command is it, where only more of that tells. */
  isIt?(argv: readonly string[]): boolean;
  /** The agent it is built on, by whose name it tells herdr what it does. */
  builtOn?: string;
  /** herdr calls a pane by this other one as well, while that works for it there: what it says then is of that one. */
  alsoCalled?: string;
  /** The title of its terminal, as neither of those two has one: it tells them apart where herdr names no command. */
  ownTitle?: RegExp;

  /**
   * For a program that tells no runtime of itself: what the title of its terminal says that it does, "unknown" where the
   * title is its own and does not tell, undefined where it is no title of its own.
   */
  says?(title: string): "working" | "blocked" | "idle" | "unknown" | undefined;

  /** The command that starts it, or goes on with the conversation `resume` names. */
  start?(how: { model?: string; resume?: string }): string[];
  /** What stands on its command line right before the first message of a new conversation, which goes in once it has asked what it asks first. Without this it takes none there. */
  first?: readonly string[];
  /**
   * What it may do without asking, and how hard it thinks, each by the name its own command has for it (or today's
   * Settings, which keep the choice), with the words that say so on its command. Read from its `--help`.
   */
  permissions?: Readonly<Record<string, readonly string[]>>;
  efforts?: Readonly<Record<string, readonly string[]>>;
  /** For one that would run everything without asking: the text of a file that makes it ask, and the words on its command that load it. */
  asks?: { file: string; source: string; words(path: string): readonly string[] };
  /** The command that signs in, for a terminal of its own. */
  signIn?: readonly string[];

  /**
   * The dialog that waits on the screen, whole and for certain; null where there is none, or none that can be read,
   * `UNREADABLE` where one waits for certain that cannot, and false where nothing waits though the runtime may say so.
   * Whether it is still the one that was read before, `sameQuestion` tells.
   */
  question?(screen: Screen): Asked | null | false;
  /**
   * The next key on the way to `answer`, by what the screen shows now: one at a time, and a look after each. The same
   * press again means that the last one has not arrived yet. null where this dialog does not take that answer.
   */
  press?(screen: Screen, answer: Choice): Press | null;
  /**
   * Before it does what the answer called `label` says it may ask for a word more, as why not: the key that goes on without
   * one. null where somebody writes there, undefined where the screen asks nothing of the kind.
   */
  asksMore?(screen: Screen, label: string): string | null | undefined;
  /** The key that keeps it from going on by itself once a limit is over; null where its screen does not say that it will. */
  staysPut?(screen: Screen): string | null;
  /**
   * The keys that let it read at once what waits in its own queue, while what it runs goes on in the background; null where
   * nothing waits, or that would cut off what it writes. `calls`: the tools that have not answered yet, by its record.
   */
  readsNow?(screen: Screen, calls: readonly string[]): string | null;
  /** What waits in its own queue as its screen shows that, the oldest first, for an agent whose record does not tell: of each its first line. */
  waiting?(screen: Screen): string[];
  /** Whether these words have it begin a new conversation. What waits behind them in its own queue is gone with the old one: it is held back until the new one is there. */
  clears?(words: string): boolean;
  /**
   * How a message names a file that goes along, so that the agent has it before it begins: a model that is told the path
   * alone has to read it first, and may not. Without this that is all it gets.
   */
  names?(path: string): string;
  /**
   * For one that takes a skill along only from a list of its own, which opens while a name stands last in its line behind an `@`: the
   * key that takes this one there (`last`), or that leads to it, by what the screen shows now; "taken" where the name stands last and
   * was taken from there; "open" where that list does not have it, or not for certain; null where there is no list. Of its `commands`
   * these are the ones with that sign, and `others` all but this one: a row without room for a whole name may be that of another.
   */
  picks?(screen: Screen, name: string, others: readonly string[]): Extract<Press, { key: string }> | "taken" | "open" | null;
  /** When the new screen alone cannot identify the input, does the change from the empty line prove this exact paste?
   * Return false to withhold Enter, undefined to use the ordinary check for a paste that filled the terminal. */
  pasted?(before: Screen, screen: Screen, words: string): boolean | undefined;
  /**
   * What its terminal shows, by the last lines of that without colours, since it has started or begun a new conversation,
   * where nobody seems to have said anything there yet; null where somebody has, or that is not certain.
   */
  unsaid?(terminal: string): string | null;
  /** The same where somebody has, as long as the place is in sight: what stands over it is of another conversation, as in a terminal in which it ran before. */
  since?(terminal: string): string | null;
  /** What of that the conversation itself says: without what its tools printed, which may be words of any other one, and while it writes an answer without what it quotes, for that is in no record of its own yet. */
  said?(terminal: string): string;
  /** Tried with the real program: what names its conversation is never the one before while the screen of a new one is empty. Of any other a record counts as proven only while the screen is not empty. */
  namesAtOnce?: true;
  /** Whether the end of its terminal says that something went wrong where nothing is written down yet: only there it is to be read. */
  fails?(terminal: string): boolean;
  /** Whether somebody looks further up in it, where it scrolls by itself: its last lines without colours are not there then. */
  isUp?(terminal: string): boolean;
  /** Whether what fills it is a talk beside the conversation, which may be written down nowhere. */
  isBeside?(terminal: string): boolean;
  /**
   * What tells that its turn has ended while something it started in it goes on, and wakes it when it ends: `told`, its
   * words to the runtime beside its status; or, where the runtime does not hand those on, the `work` of its record, and
   * with it `shown`, its screen at rest, null while something covers that. The screen counts what an earlier turn started
   * too, which nobody waits for: the record leaves that out.
   */
  background?: { told?(words: string): boolean; shown?(screen: Screen): boolean | null };
  /** The runtime can report work across several turns. Consult the prompt only where the record has no answer. */
  activity?(screen: Screen): { working: boolean; count?: number } | null;
  /** How many questions it says on its screen that it goes on without, and that a message answers; null where what covers that, or cuts it off, leaves it open. Where they outlast its turn it has `activity` too. */
  asides?(screen: Screen): number | null;
  /** The question above the message line that Enter answers directly, so a reply never goes into the follow-up queue. */
  replyTo?(screen: Screen): string | null;
  /** Whether its terminal counts commands that it left running, by its last lines without colours: they end with it, and nobody waits for them. */
  leaves?(terminal: string): boolean;
  /**
   * What it calls the conversation, by the title it gives its terminal: null while that has no name, undefined where the
   * title only tells what it does now. Without this function all of the title is the name.
   */
  topic?(title: string): string | null | undefined;
  /** What it calls the conversation in its reports to herdr-core counts before the title of its terminal. */
  reportsTopic?: true;
  /** Whether it says that it makes its conversation shorter now: that may take a minute, and is nothing of what it was asked to do. */
  compacts?(screen: Screen): boolean;
  /**
   * Reads the answer it is writing from its screen, handed one look after the other: an answer longer than the screen is
   * put together. null where the screen shows none, or it is not certain that these are the agent's words.
   */
  writes?(): (screen: Screen) => Written | null;
  /**
   * The same from the program itself, where a server of its own tells it to whoever listens: calls `hear` with what it
   * writes in the conversation of `record`, null for nothing, until the function it gives back is called. No screen is
   * read for it, and the text is Markdown as the agent writes it, whose end may have signs that are not closed yet.
   * Without a `record` it is not known yet which one it will be: for a server that does not repeat what was before.
   */
  tells?(record: string | null, hear: (written: Written | null) => void): () => void;
  /** The next message it proposes by itself. */
  suggestion?(screen: Screen): string | null;
  /**
   * The key, or two parted by a space, that keeps a message for after this turn, where Enter does something else with it. One
   * that is not the same everywhere, or that a person can set, is asked for by the pane: any of these does it, and none where
   * nothing does. `isElsewhere`: it runs on another PC, whose files are not here.
   */
  queueKey?: string | ((running: Running, isElsewhere: boolean) => Promise<readonly string[]>);
  /** Its queue takes a command for words to the model: while it works one goes in with Enter, which has it done at once, as in its terminal. */
  queuesWords?: true;
  /** How many messages wait in its own queue, for an agent that shows their number, or a part of each, in place of all their words. */
  queued?(screen: Screen): number;
  /**
   * The same for what stops its work, where that is not `esc`, by what the screen shows now. null where it shows none: the
   * key that stops one agent quits another that has just come to rest.
   */
  stop?(screen: Screen): string | null;
  /**
   * So long after each key that stops it, in ms, an agent that wants two sets its count of them to none again, also where it
   * was stopped by them: one stop's end of that between the two keys of the next leaves it at work.
   */
  forgets?: number;
  /**
   * For how many seconds it says that it works, null where it does not, and how many times that it was stopped: for an
   * agent whose lists, records or way of typing take the key that stops it first. By these it shows whether one did.
   * `open`: a list or view covers part of the screen and takes the key first, so closing it may uncover an earlier stop.
   */
  turn?(screen: Screen): { seconds: number | null; stops: number; open?: boolean };

  /** The model and the effort it runs, by what its terminal shows and what its record said last; null where the record says nothing new. */
  runs?(screen: Screen, recorded: Runs | null): Runs;
  models?: ModelChoice;

  /** How it is asked something beside its conversation. */
  aside?: Aside;

  /** It loses an Enter that comes sooner after the words than this, in ms, though it shows them already. */
  entersAfter?: number;
  /** On Windows it gets a paste as keys, one after the other: so long each may take, and so long after the last one an Enter is a line break to it, in ms. */
  asKeys?: { each: number; after: number };

  /** What makes words of a message that starts with "!", which many run in the shell of their pane and ask nobody; "" where it is words by itself. Tried with the program: without this nobody knows, and none is sent. */
  shell?: string;
  /** What begins a message that it would run, where that is more than a "!": `shell` makes words of these too. */
  signs?: RegExp;

  /** What it does for a message that starts with `/` and one of these names, in `folder`. The pane's `processes`, and its conversation where that is known, tell which of a person's settings they have. */
  commands?(folder: string, processes: Running["processes"], record?: string): Promise<Command[]>;
  /**
   * For one whose list of commands is open while one stands in its line, and whose Enter takes the chosen row then: how many rows are
   * `name` where the chosen one is, or begins so and is not `isWhole`; 0 where that is another command, which any may be where it has
   * none of that name, and null where no such list is.
   */
  takes?(screen: Screen, name: string, isWhole: boolean): number | null;
  /** A paste opens that list for certain, so it is waited for, and "anywhere" also for a word with a `/` that ends a message, which Enter would make the first one of it. Others may open it for keys alone, or did for a paste in an older version: they are looked at for a moment, and only for a command that nobody here knows. */
  opensList?: true | "anywhere";
  /** What is to have words behind it that list only writes down, and closes: one more Enter carries it out. */
  writesDown?: true;
  /**
   * Whose row that list has for the command of this name: its own, or that of one which somebody added, beside which may be one of its
   * own too. "none" for one that is there all the same: a blank behind it closes the list, and Enter carries it out then, as it does
   * the added one of two. It is "none" as well where Enter would make another command of the name, and takes it as it stands with a blank.
   * null where nobody here knows of one: a blank may make words to the model of it. For `/deploy` it is `/skill:deploy` where that is
   * the whole name of it, and Enter may take another for it: that is written in its place. `isElsewhere` as for `queueKey`.
   */
  hasRow?(name: string, running: Running, isElsewhere: boolean): Promise<"own" | "added" | "none" | `/${string}` | null>;

  /** Its own record of what was said. */
  records?: Records;
  /** Whether the program started with these arguments holds its conversation in its provider's cloud, of which no record on this PC can be read. */
  isRemote?(argv: readonly string[]): boolean;
  /** What its screen shows without what counts on by itself while it works, so that two that say the same are the same. */
  steady?(screen: Screen): Screen;
  /**
   * While it works its pane stays in that conversation, as tried with the program: a new one waits for the end of the turn,
   * or is refused. OpenCode and omp go to a new one at once, and their status tells nothing of it.
   */
  staysAtWork?: true;
  /** What is left of its accounts' allowance. */
  limits?: Limits;
  /** Its helpers ask nobody before they do something: whatever its terminal asks is of the conversation itself. */
  quietHelpers?: true;
}

interface Run { argv: readonly string[]; input: string; folder: string; env?: Readonly<Record<string, string | undefined>>; /** What it keeps all the same, where that is known before. */ left?: string }
/** A run of its own command without a terminal, that may only read, starts nothing of the person's own that it can do without, answers once and leaves nothing behind: neither in the conversation nor beside it. */
export interface Aside {
  /** The run has the whole conversation. Without this it is told the end of it in words. */
  copies?: true;
  /** `record` is the conversation, `folder` where its pane works, `processes` what runs there. What `words` says goes to the standard input as `input`: everybody on this PC can read the arguments of a command. */
  run(record: string, folder: string, words: string, signal: AbortSignal, processes: Running["processes"]): Run | Promise<Run>;
  /** What one line of its output says: the last `text` is the answer, unless it `failed` or the run did not end well. `left` names what the run keeps all the same. */
  read(line: string): { text?: string; failed?: true; left?: string } | undefined;
  /** Takes that away; `signal` when there is no more time for it. */
  clear?(left: string, signal: AbortSignal): Promise<unknown>;
}

export interface Limits {
  /** The accounts it is signed in to on this PC. Nobody is asked yet, and no key is read that does not lie beside the name. */
  accounts(): Promise<Account[]>;
  /** Asks the program's maker as the program itself does, for the account that `ask` signs in. null: that account has none of it. */
  read(ask: Ask, account: Pick<Account, "ids" | "name" | "workspace">, /** Throws where it was hidden meanwhile: for one that does without `ask`. */ check?: () => void): Promise<Pick<Limit, "plan" | "windows" | "extra" | "spare"> & { /** Its name, and what it may be hidden by, where only the answer tells it. */ name?: string; ids?: readonly string[] } | null>;
  /** The hub knows this service too. */
  inHub?: true;
  /** What its maker says with a 403 where the sign-in is over. Any other 403 of it is that nobody is told the numbers, as of a company's account. */
  revoked?: RegExp;
}

export interface Account {
  /** By any of which a person has hidden it. */
  ids: readonly string[];
  /** What tells its owner from the next one at the same place, where the first id does not: a digest of its key, say. */
  whose?: string;
  /** By this name the old Ovis signs the program in to it again, which tells of a page to do that on. */
  renew?: string;
  /** Its address, or another name to know it by. */
  name: string;
  /** Whose allowance it uses, where one person has more than one. */
  workspace: string | null;
  /** The name does not say whose it is: another PC may have the same for somebody else. */
  here?: true;
  /** The key the program has now, with the plan it notes beside it, or why there is none: it has ended, and only the program makes a new one; or the keychain does not give it. `as`: how the maker wants it, where that is not `Bearer`. */
  key(): Promise<{ key: string; /** The scheme it goes by, `Bearer` where nothing is said; null where its maker looks for it in what is asked alone. */ as?: string | null; plan?: string | null } | { none: "signed_out" | "locked" }>;
  /** What the program itself showed last, and when, for the time its maker does not answer. */
  shown?(): Promise<Pick<Limit, "windows"> & { read: number } | null>;
}
/** The JSON at an address, asked as an account; `body` is posted. Whoever does it keeps the key. What it throws has the maker's `status`. */
export type Ask = (url: string, headers?: Record<string, string>, body?: unknown) => Promise<unknown>;

export type Command = Commands["commands"][number];

/** The words an agent has written since its last call of a tool, as Markdown; `part` is another number for others. `over`: it writes no more of them, and its record has them soon, if it does not yet. */
export interface Written { part: number; text: string; over?: boolean }

/** What a terminal shows, a line per row, with its colours (SGR) as far as the runtime gives them. */
export type Screen = string;

/**
 * A question as far as its screen tells it: which time it was asked is the server's to know. `cut`: the screen shows only
 * a part of `about`, or of an answer that ends with `…`. The whole is the `detail` of the record's call that has no
 * answer yet, and holds that part; where none does, the question is for the terminal. `plan`: the same call has as Markdown
 * what the screen shows drawn, and where none does, that has to do. `called`: its program may leave out some of a call, or put
 * two lines on one row, and says nothing of it. So the card has what the record's call of this `tool` was given, where that is
 * certain. `part`: what the screen has of that call alone, `…` where none of it can be read, and empty where the tool says
 * nothing of its calls. `beside`: what the program says of it by itself, as why it asks. Without a `tool` something covers what
 * it is about, and nothing on the screen tells which call that is. `alone`: the one file of a change that it shows, though there
 * may be others. What stands under the answer that allows it says so, until the record's call tells. `elsewhere`: another
 * conversation asks, so its call is in no record of this one.
 * `under`: what stands under an answer, by that one's id, where the program shows it only while its pointer is there. The
 * question stays the same one, but only who has seen these words can give that answer, and with `MORE` behind them nobody from a card (`answersOf`).
 * `left`: for so many seconds its program still waits.
 * `writing`: its line for own words is open, and nothing on the screen tells whether it takes several.
 */
export type Asked = Omit<Question, "kind" | "id" | "pane" | "asked" | "ends" | "screen" | "ours"> & {
  ours?: Ours[keyof Ours][] | undefined; cut?: true; called?: { tool?: string; part: string; beside?: string }; alone?: string; elsewhere?: true; under?: Readonly<Record<string, string>> | undefined; left?: number | undefined; writing?: true;
};
/** `many`: the card took several. */
export type Choice = Pick<Answer, "options" | "text" | "over"> & { many?: boolean };

/**
 * One key by its name (`enter`, `down`, `space`, `s`), or text to paste. `at` is how the dialog stands before it, so that
 * two keys down in a row are two presses. `last` hands the answer in, or with `shows` only has the program say what that one
 * means: it stands under it then (`Asked.under`), and is given anew by whoever has seen that.
 */
export type Press = { at: string } & ({ key: string; last?: true; shows?: true } | { text: string });

/** A picture as a record keeps it: `data` in base64. */
export interface Picture { type: string; data: string }

/** One file or database row, an identified but unwritten conversation, several files of which its program has each open
 * and the screen tells one (`among`; `moves`: it goes from one to another at work as well), a conflict (null), or no evidence (undefined). */
export type Claim = string | { path: string; as: string } | { begun: string } | { among: readonly string[]; moves?: true } | null | undefined;

export interface Records {
  /** Records that may be the pane's, likeliest first. Which one it is, the screen decides: `read` it and compare, or ask what it is `known` by. */
  of(running: Running): Promise<string[]>;
  /** The last lines of a record that its agent's screen shows too, as many as a record is known by: the end of what `read` tells as `shown`, where that takes less than `read` does. */
  known?(record: string): Promise<string[]>;
  /**
   * Which record the pane's program itself says it is in. A live selection is asked for
   * before the screen is read: a path is its record, `begun` names an unwritten conversation, and `undefined` leaves it to the
   * screen. With `fresh`, any cached answer is set aside (for a check before typing).
   */
  own?(running: Running, records: readonly string[], fresh?: boolean): Promise<Claim>;
  /** A live, pane-specific hook. A shared server's hook is never one. `hint`: the programs inside the pane have this hook as well, so its record is the pane's own only as far as the screen bears that out; undefined where it names none that could be. */
  reported?(running: Running, report: NonNullable<Running["report"]>): Promise<Claim | { hint: string | undefined }>;
  /** Whether a program talks there and nobody else: no terminal shows that, though it may have been started in this very one. */
  fed?(record: string): Promise<boolean>;
  /** With `holds`: words make none of its records certain here, as several conversations that quote each other are open. Asked only where `own` tells nothing. */
  crowded?(running: Running): boolean;
  /** Its `own` tracks every change of conversation itself (such as a live process lock), so `Chats` asks it first. */
  holds?: true;
  /**
   * A stretch of a record: the newest entries, those before `before`, or what came after `after`. null when what stood
   * before `after` is not so any more, as somebody went back to an earlier message: read the newest again. With `files` a
   * turn that ends tells what it changed, for which more of the record is read.
   */
  read(record: string, from?: ({ before?: string; retained?: true } | { after: string }) & { files?: boolean }): Promise<Stretch | null>;
  /** What goes on beside its answers, since its last turn began, or with `far` as far back as somebody looks. It may be asked every few seconds: who is asked again reads only what is new. */
  work?(record: string, far?: boolean): Promise<Pick<Work, "goesOn" | "tasks" | "plan" | "made" | "titles" | "calls" | "queue" | "rings" | "goal" | "worked" | "whole" | "activity">>;
  /** For one that stays in its conversation while it works: whether a turn goes on there, by its own lines. One that was open while the pane rested, at `since`, and has written nothing after that ended with its program, which nobody writes down. */
  inTurn?(record: string, since?: number): Promise<boolean>;
  /** Whether it left commands running, since then, whose end it does not tell: only that nobody knows. */
  leaves?(record: string, since: number): Promise<boolean>;
  /** The pages it has put on the web, the last one first. All of a record is read for them, once. */
  pages?(record: string): Promise<Page[]>;
  /** What somebody asked it beside the conversation, where it keeps that itself. */
  sides?(record: string): Promise<Sides>;
  /** The record of the helper that one of these tasks is: `read`, and all that reads a record, takes it too. null for a task that is none, or has none yet. */
  helper?(record: string, task: string): Promise<string | null>;
  /**
   * The records in which a call may wait whose request stands in the same terminal: of all that this conversation has begun, and
   * of what these have. With this function nobody else asks there but a program. Without it a helper may that nothing names yet.
   */
  family?(record: string): Promise<string[]>;
  /** The folder beside the project in which it keeps files for this conversation, and from which it names them; null where there is none. */
  scratch?(record: string): Promise<string | null>;
  /** The model of its last answer and how many tokens that had to read, where `read` tells no `runs`. */
  ran?(record: string): Promise<Pick<Task, "model" | "tokens">>;
  /** All of an entry whose `detail` is true: what a tool was given, and what it answered. */
  detail(record: string, entry: string, end?: number): Promise<Detail & { /** Which call it was, as the program names it. */ call?: string } | null>;
  /** The picture `n` of an entry that has `pictures`, which only such records tell. */
  picture?(record: string, entry: string, n: number, end?: number): Promise<Picture | null>;
  /** Another one whenever the record has changed: cheap enough to ask of every candidate, every second. */
  mark(record: string): Promise<string>;
  /** How many bytes it has, where it is a file of its own. */
  size?(record: string): Promise<number>;
  /** What a person knows the conversation by who wants to go on with it; null for one nobody said anything in, or a helper's. */
  about(record: string): Promise<About | null>;
  /** What a person said first in it as its chat has it: without what somebody went back from, and what a program wrote in their place. null where that is not certain, as in a record too long to be read whole for it. */
  first?(record: string): Promise<string | null>;
  /** A conversation may be open in another folder than the one it is looked for in. */
  anywhere?: true;
}

export interface About {
  /** What `start` goes on with it by. */
  resume: string;
  /** The folder it was in, and the others it worked in too. */
  folder: string;
  others?: string[];
  title: string;
  /** When something was last said in it. */
  at: number;
}

/** What the runtime knows of the program in a pane. */
export interface Running {
  folder: string;
  /** The processes in front, the program's own first. */
  processes: readonly { pid: number; argv: readonly string[] }[];
  /** The conversation herdr reports for it: an id, or a file. */
  session: string | null;
  /** The hook and the kind of reference it gave, where the runtime tells both. */
  report?: { agent: string; source: string; kind: string; value: string };
  /** The record the foreground process holds, where its host can prove it. A conflict answers null. */
  held?(agent?: string, fresh?: boolean): Claim | Promise<Claim>;
  /** Whether several conversations of OmO are open in this folder, as far as the host sees: they quote each other, and words alone make none of them certain. */
  crowded?(): boolean;
  /** No program: somebody looks for the earlier conversations of the folder, of which there may be many. */
  past?: true;
}

export interface Stretch {
  /** Oldest first. One with an id that was told before replaces it: a tool call that has ended meanwhile. */
  entries: Entry[];
  /** Lines of these entries that the agent's screen shows too, oldest first: by them a record is known as the pane's. Before them, in the newest page of a record that tells what stands before it (`heads` in jsonl.ts), the last such lines of what does: as many as these lack to those a record is known by. */
  shown: string[];
  /** When a person wrote last before these entries: only in such a newest page that has no word of theirs itself, and only where one did. */
  wrote?: number | null;
  /** Where older entries end; null at the record's beginning. */
  before: string | null;
  /** Where to go on: at the oldest call that has no answer yet, else at the end. */
  after: string;
  /** What commands printed that were to open a pull request: its address often stands nowhere else. */
  opened?: { at: number | null; text: string }[];
  /** The model and the effort as these lines say them last. */
  runs?: Runs;
}
