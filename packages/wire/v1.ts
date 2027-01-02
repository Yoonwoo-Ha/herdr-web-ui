/**
 * Everything the client and a PC say to each other under /v1, each shape once: the check, and the type made from it.
 *
 * Whoever reads a message drops the fields it does not know (z.object does) and skips the things it does not know
 * (`known`), so either side may be the newer one. Until the new client ships, shapes here may still change; from then
 * on they only grow.
 *
 * A word that is new in a list of words must not take along what it stands in: whoever reads has `word` for such a list,
 * which says what it is then. A request with such a word is refused instead, as nobody guesses what is to be done.
 */
import * as z from "zod/mini";
import { Allows, id, known, MOST_LOOKS, type Pc, pc, Pin, Question, request, time, word } from "./v1-first.ts";
export { Allows, Changed, COLLIE, Ended, Entity, entitiesIn, Event, Failure, isCollie, keyOf, known, Limit, MOST_LOOKS, OtherPc, OWN_ANSWERS, OWN_CHROME, type OwnAnswer, Pane, Pc, Pin, Question, Receipt, Shape, Status, Stopped, Tab, Workspace, Writing } from "./v1-first.ts";

/** Columns or rows of a terminal, also as an address says them. */
const cells = z.coerce.number().check(z.int(), z.gte(1), z.lte(1_000));

/**
 * POST /v1/look: the chats this page shows now, none while nobody sees it. `reader` is a name the page made up for this
 * one `/v1/events?reader=`, which from then on tells what their agents write, until that ends. 404: there is no such stream
 * any more. The next stream says with `&before=` which one it takes the place of, as the PC may not have seen that end.
 */
export const Look = z.object({ reader: id, panes: z.array(z.object({ pc, pane: id })).check(z.maxLength(MOST_LOOKS)) });
export type Look = z.infer<typeof Look>;

// ── Answering and sending ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The chat includes its conversation with answers, stops and model changes as well as messages.
 * A notification or an older client may have only the pane and the question.
 * POST /v1/panes/:pane/answer. `options` in the order they were chosen, `text` where the question takes one. With `screen`,
 * for a dialog that cannot be read: one of the `KEYS`, or else `text`, which goes in without Enter; and only while the
 * terminal shows the screen of this `id` still. With `back` it is no answer: the question before this one is to come again.
 * `over`: what the question was `given` where this was chosen. Its text may go; any other stays, and with it the question.
 */
export const Answer = z.object({ request, conversation: z.optional(id), question: id, options: z.array(id), text: z.nullable(z.string()), screen: z.optional(id), back: z.optional(z.literal(true)), over: Question.shape.given });
export const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "up", "down", "left", "right", "space", "tab", "esc", "enter"] as const;
export type Answer = z.infer<typeof Answer>;

/**
 * POST /v1/panes/:pane/message. `files` are the lines that tell the agent of them: each the path on the PC, as an upload
 * answered it, and before that "Image 2: " for a picture that stands in `text` as "[Image #2]". `conversation` is the chat's
 * that the person wrote it to: a message that was kept for hours must not land in another one. null, as of a chat that
 * is the terminal's text, asks for nothing: a new agent has no record before its first message. `over`: the words that
 * stand in the line for messages, as a receipt told them. Where they still do, and nothing else, this one takes their place.
 * `stop`: the same for what that stop put back there, which whoever asked for it has. `run`: that of the PC as it was written: in
 * another one the pane has its id anew, and is another agent's.
 */
export const Message = z.object({ request, conversation: z.optional(z.nullable(id)), text: z.string(), files: z.array(z.string()), over: z.optional(z.string()), stop: z.optional(request), run: z.optional(id) });
export type Message = z.infer<typeof Message>;

/** So large a file may be that somebody sends along, and so many a web page is given at once. */
export const MOST_BYTES = 32 * 1024 * 1024, MOST_GIVEN = 20;
/** POST /v1/panes/:pane/files?name=, the file as the body: where the PC keeps it, for a message's `files`. */
export const Uploaded = z.object({ path: z.string() });
export type Uploaded = z.infer<typeof Uploaded>;

/**
 * POST /v1/panes/:pane/pieces?name=&of=&at=&size=, a piece of such a file as the body: over a slow line a file takes
 * minutes, and a cut is to cost no more than a piece. `of` is an id that whoever sends it makes up for the file, which has
 * `size` bytes, and the piece begins after the first `at` of them; without `at` none is sent, that only asks. The answer
 * says how much is `there` from its beginning, which is where the next piece begins, whatever was lost on the way; and
 * once all of it is, where the PC keeps it. `sum` tells other bytes of the same file apart, as of a photo drawn once more.
 *
 * A message lies in every window of a device, and each hands it over, so `by` names the one that sends. One has the turn
 * at a time, and the others are told how long to `waits` before they ask again: whichever does so once it is silent goes on.
 *
 * POST /v1/panes/:pane/browser/pieces, the same for a file that somebody gives the web page beside the pane (`files` of
 * BrowserInput). It has its own name there, as the page sees that, and is gone once the page has no more use for it, or where none
 * has been given it ten minutes after the last piece of all that is sent together: those have the same `of` but for a number at
 * its end, as `-0`.
 */
export const Piece = z.object({ there: z.int(), path: z.optional(z.string()), waits: z.optional(z.int()) });
export type Piece = z.infer<typeof Piece>;

export const CHAT_KEYS = ["esc", "tab", "up", "down", "left", "right", "enter"] as const;
/** A single press on Chat's touch row, sent once while this agent is still running. */
export const ChatKey = z.object({ request, key: z.enum(CHAT_KEYS), agent: id, conversation: z.optional(id), run: z.optional(id) });
export type ChatKey = z.infer<typeof ChatKey>;
/** POST /v1/panes/:pane/stop ends what the agent does now. `delivered`: its turn is over; what it started in the background goes on. */
export const Stop = z.object({ request, conversation: z.optional(id) });
export type Stop = z.infer<typeof Stop>;
/**
 * POST /v1/panes/:pane/now lets the agent read at once the messages that wait for it. `delivered` also where it has read
 * them by then, or writes an answer, after which it does: then nothing was typed. `failed`: it does something from which it
 * cannot be taken.
 */
export const Now = Stop;

/**
 * POST /v1/panes/:pane/later, of a chat that ends with a `limit` (`limitIn`): says `text` to the agent once that is over, though nobody
 * has Ovis open then or it started anew. Once, and only where the pane is in that chat still and nobody has said anything
 * there since `entry`. `delivered`: it is kept, and `Chat.later` tells until when. With `off` it is taken back; or, where
 * the program would go on by itself, that is.
 */
export const Later = z.union([z.object({ request, off: z.literal(true) }), z.object({ request, conversation: id, entry: id, text: z.string().check(z.regex(/\S/), z.maxLength(2_000)) })]);
export type Later = z.infer<typeof Later>;

/** POST /v1/panes/:pane/seen, of a pane that is `done`: somebody looked at the work that ended at its `since`. It is `idle` then, on every device. */
export const Seen = z.object({ since: z.nullable(time) });
export type Seen = z.infer<typeof Seen>;

/** POST /v1/mute, of a PC this device reaches by itself, which calls for its own panes and for those of the PCs behind it: whether nobody wants to hear of `pane`, by the id today's Ovis has for it, of the PC `pc` where it is not its own. The pane is `quiet` then. */
export const Mute = z.object({ pane: id, pc: z.optional(id), on: z.boolean() });
export type Mute = z.infer<typeof Mute>;
/** POST /v1/lock, of the PC that `pane` is on: whether it refuses to end that. The lock goes with the terminal, wherever that is moved, and is over with it. */
export const LockChange = z.object({ pane: id, on: z.boolean() });
export type LockChange = z.infer<typeof LockChange>;
/** POST /v1/pin, of the PC whose `Pc.pins` that is: pins it behind the others, or no more. With `before`, one that is pinned goes before that other one, or behind them all (null): 200, and 204 of an Ovis that does not know this yet. */
export const PinChange = z.object({ pin: Pin, on: z.boolean(), before: z.optional(z.nullable(Pin)) });
export type PinChange = z.infer<typeof PinChange>;

// ── Reading ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One entry of a conversation. `detail`: there is more to ask for when it is opened. */
export const Entry = z.discriminatedUnion("type", [
  // `pictures`: so many are to be had at the entry's address, one after the other from 0; without a word beside them `text` is empty
  z.object({ type: z.literal("user"), id, at: z.nullable(time), text: z.string(), files: z.array(z.string()), pictures: z.optional(z.number()) }),
  // `update`: said on the way, as far as the record tells it from the answer. `ends`: the turn was over with it, where the record says so there: what comes after it is another turn, also where nothing tells what woke the agent. One of its own `pictures` it drew. `hands`: files that it gave to the person, with a link to each. `asks`: a question that it goes on without; a message answers it
  z.object({ type: z.literal("text"), id, at: z.nullable(time), text: z.string(), update: z.optional(z.literal(true)), ends: z.optional(z.literal(true)), hands: z.optional(z.literal(true)), asks: z.optional(z.literal(true)), pictures: z.optional(z.number()) }),
  z.object({ type: z.literal("thinking"), id, at: z.nullable(time), text: z.string() }),
  // `says`: its `summary` is what the agent says it is for, and not what it was given
  z.object({ type: z.literal("tool"), id, at: z.nullable(time), name: z.string(), summary: z.string(), says: z.optional(z.literal(true)), ok: z.nullable(z.boolean()), detail: z.boolean(), pictures: z.optional(z.number()) }),
  // at the end of a turn, the files its tools changed, each by its whole path, and which of them are new or gone now, as far as the record tells. What a command changed no record tells. `lines`: of each of `changed`, in its order, how many lines are new since the turn began and how many gone, null where the record does not tell
  z.object({ type: z.literal("files"), id, at: z.nullable(time), changed: z.array(z.string()), added: z.optional(z.array(z.string())), deleted: z.optional(z.array(z.string())), lines: z.optional(z.array(z.nullable(z.object({ added: z.number(), removed: z.number() })))) }),
  /**
   * What no person and no model said. `failed`: an error, which ends the turn where nothing comes after it. `of` tells what else it is:
   *   session  another session's message; `title` is the name of that one
   *   task     what a task in the background came to, `title`; `ended` where it did not end well
   *   summary  the conversation goes on from this summary of it, which may be empty
   *   output   what a command printed that the person ran
   *   stop     the person ended the turn
   *   cut      the program ended in the middle of the turn, of which nothing more comes
   *   recap    what the agent wrote for whoever comes back after a while: what was done, and what comes next
   * `limit`: what the account may use up is used up, until it `opens` again; null where nothing says when.
   * `tokens`: of a summary, how many the conversation took before it and after it, where its record says both.
   */
  z.object({ type: z.literal("note"), id, at: z.nullable(time), text: z.string(), failed: z.optional(z.literal(true)), of: z.optional(word(["session", "task", "summary", "output", "stop", "cut", "recap"], undefined)), title: z.optional(z.string()), ended: z.optional(word(["failed", "cancelled"], "failed")), limit: z.optional(z.object({ opens: z.nullable(time) })), tokens: z.optional(z.object({ before: z.number(), after: z.number() })) }),
]);
export type Entry = z.infer<typeof Entry>;
/** The entries of a chat. One this version does not know stands there as a note, with its text where it has one. */
export const entriesIn = (items: readonly unknown[]): Entry[] => items.flatMap((item) => {
  const read = Entry.safeParse(item);
  if (read.success) return [read.data];
  const other = z.object({ id, at: z.catch(z.nullable(time), null), text: z.catch(z.string(), "") }).safeParse(item).data;
  return other ? [{ type: "note" as const, ...other }] : [];
});
/** Whether it is words to the agent or from it: somebody's, its own, or another session's. */
export const isSaid = (entry: Entry): entry is Extract<Entry, { type: "user" | "text" | "note" }> => entry.type === "user" || entry.type === "text" || (entry.type === "note" && entry.of === "session");

/** The limit a chat ends with, whatever its program has noted since; undefined where somebody said something after it, or stopped the agent, or that went on or failed at something else. `entry` and `Chat.later` of /v1/panes/:pane/later are about this one. */
export function limitIn(entries: readonly Entry[]): Extract<Entry, { type: "note" }> & { limit: { opens: number | null } } | undefined {
  // the files that the turn changed are told after its last word
  const last = entries.findLast((entry) => entry.type !== "files" && (entry.type !== "note" || entry.limit || entry.failed || isWord(entry)));
  return last?.type === "note" && last.limit ? { ...last, limit: last.limit } : undefined;
}
/** Whether somebody said something with it, if only that the agent is to stop. */
export const isWord = (entry: Entry): boolean => entry.type === "user" || (entry.type === "note" && (entry.of === "session" || entry.of === "stop"));

/**
 * What a program runs: the model by the name it takes itself and as a person reads it, and how hard it thinks, null where
 * nothing says so. `context`: how many tokens the conversation takes of the `window` there is for it, null where
 * that is not known now. `plans`: it is in plan mode, where it changes nothing. `over`: its record says that its turn has
 * ended, which its status tells a little later; only of a program that writes down where each one begins and ends. `recap`:
 * what a note of that kind has, of a program that only shows it on its screen, for as long as it does. What is
 * left out is not known or, after `after`, as it was.
 */
export const Runs = z.object({
  model: z.optional(z.object({ id: z.string(), name: z.string() })), effort: z.optional(z.nullable(z.string())),
  context: z.optional(z.nullable(z.object({ used: z.number(), window: z.number() }))), plans: z.optional(z.boolean()),
  over: z.optional(z.boolean()), recap: z.optional(z.nullable(z.string())),
});
export type Runs = z.infer<typeof Runs>;

/** Something an agent started that goes on beside its answer: a command, a helper. `lost`: its program is another one by now, and took it along. */
export const Task = z.object({
  id, title: z.string(), state: word(["runs", "done", "failed", "cancelled", "lost", "unknown"], "unknown"), began: z.nullable(time), ended: z.nullable(time),
  /** It is a helper, whose own conversation is at /v1/panes/:pane/chat?helper=:task. */
  talks: z.optional(z.literal(true)),
  /** The tool such a helper called last. */
  step: z.optional(z.string()),
  kind: z.optional(word(["helper", "command", "monitor", "workflow"], undefined)),
  /** The model of a helper as a person reads it, and how many tokens its last request held. */
  model: z.optional(z.string()), tokens: z.optional(z.number()),
});
export type Task = z.infer<typeof Task>;

/**
 * GET /v1/panes/:pane/chat, the newest entries. With `?conversation=` of the last answer and its `&after=`, what came
 * since; with its `&before=`, a page of older ones. An entry with a known id replaces that one. With `?once` nobody
 * looks on, and the list does not tell of what comes after it.
 */
export const Chat = z.object({
  /** Whether the entries are the agent's own record or, where none agrees with the screen, the terminal's text. */
  from: word(["record", "screen", "other"], "other"),
  /** For the terminal's text, why it stands there: the agent runs on another machine, Ovis reads no record of that agent, its conversation runs in its provider's cloud and has no record on this PC, nobody can tell for certain just now which conversation it is in, its record could not be read, or none agrees with the screen, as before the first message. */
  why: z.optional(word(["elsewhere", "agent", "cloud", "unsure", "unreadable", "none"], undefined)),
  /** Another one when the pane goes on with another conversation; null for a record without entries where nobody has said anything yet, and for the terminal's text, but where the program proves which one it has begun. */
  conversation: z.nullable(id),
  /** These are the newest and take the place of all that was read before. So it is also where the pane has moved on to another conversation, or somebody went back to an earlier message. */
  fresh: z.boolean(),
  entries: z.array(z.unknown()),
  /** Where older ones end; null at the beginning, and in what came `after`. */
  before: z.nullable(z.string()),
  /** Where to go on; null in a page of older ones, and for the terminal's text. */
  after: z.nullable(z.string()),
  runs: z.optional(Runs),
  /** Its model can be changed at /v1/panes/:pane/model, by who names this: another one as soon as another program runs in the pane. */
  program: z.optional(z.string()),
  /** Its screen shows messages that wait in the agent's own queue. */
  waits: z.optional(z.literal(true)),
  /** The messages that wait for the agent, whoever sent them, where its record tells: the oldest first. */
  queue: z.optional(z.array(z.string())),
  /** A command waits in the agent's own queue that has it begin a new conversation: what is sent behind it is held on the PC until that is there. */
  clears: z.optional(z.literal(true)),
  /** They can be read at once, with /v1/panes/:pane/now. */
  now: z.optional(z.literal(true)),
  /** When its agent is told to go on, as somebody asked for at /v1/panes/:pane/later; null where its program says that it goes on by itself once the limit is over. */
  later: z.optional(z.nullable(time)),
  /** Whose it is: with `?helper=` the id of a task that `talks`, all that is at /v1/panes/:pane/chat but the search is of its conversation. A PC that knows no helpers tells that of the pane. */
  helper: z.optional(z.string()),
  /** What that one works on, where that is not long ago. */
  task: z.optional(Task),
  /** What the clock of the PC says, by which its entries have their times. */
  clock: z.optional(time),
});
export type Chat = Omit<z.infer<typeof Chat>, "entries"> & { entries: Entry[] };

/**
 * GET /v1/panes/:pane/model?program=: what the program the chat named offers. `usual`: the effort a model has when nobody chose one. `keeps`: the
 * program also takes what is picked as its default for new sessions.
 */
export const Models = z.object({
  models: z.array(z.object({ id: z.string(), name: z.string(), efforts: z.array(z.string()), usual: z.nullable(z.string()) })),
  keeps: z.optional(z.literal(true)),
});
export type Models = z.infer<typeof Models>;

/**
 * POST /v1/panes/:pane/model: one of the two, by the id it was listed with, in the `program` the chat named. `delivered`:
 * the program said on its screen that it did it. `stop` as with a message.
 */
const Name = z.string().check(z.regex(/^[\w.:/@[\]+-]{1,200}$/));
const change = { request, conversation: z.optional(id), program: z.string(), stop: z.optional(request) };
export const ModelChange = z.union([z.object({ ...change, model: Name }), z.object({ ...change, effort: Name })]);
export type ModelChange = z.infer<typeof ModelChange>;

/** POST /v1/panes/collie/allows: what it does without a question from now on, and what it asks already with it. `turn`: that of the choice it takes the place of. After another one it is refused, so none that comes late undoes a later one. */
export const AllowsChange = z.object({ request, allows: Allows, turn: z.number() });
export type AllowsChange = z.infer<typeof AllowsChange>;
/** POST /v1/panes/collie/conversation: goes on with one of the pane's `earlier` ones, or with a new one for null. The one it leaves is an earlier one then. Not while it works or asks. */
export const ConversationChange = z.object({ request, to: z.nullable(z.string()) });
export type ConversationChange = z.infer<typeof ConversationChange>;
/** What a person says of a Collie: its name in one line, what it is for, and which of the drawn faces it has. */
export const CollieAbout = z.object({ name: z.string().check(z.trim(), z.minLength(1), z.maxLength(40), z.regex(/^[^\p{Cc}\u2028\u2029]+$/u)), about: z.string().check(z.trim(), z.maxLength(500)), face: z.string().check(z.regex(/^[a-z]{1,20}$/)), /** Which agent it is, one of `CollieAgent`; without it that stays as it is. Another one begins a new conversation. */ agent: z.optional(z.string().check(z.regex(/^[a-z]{1,20}$/))) });
export type CollieAbout = z.infer<typeof CollieAbout>;
/** `POST /v1/collies` makes one and answers a `Changed`: the same `request` makes no second one. A `Failure` with `working`: another one, begun by an Ovis from before there were several, is to end its turn first. `POST /v1/collies/:id` has a `CollieAbout`, which holds from its next conversation or start; with another agent a `Failure` with `working` or `question` while it is at something. */
export const NewCollie = z.extend(CollieAbout, { request });
export type NewCollie = z.infer<typeof NewCollie>;
/** What `POST /v1/collies/:id/gone` answers, or a `Failure` with `working` or `question` while it is at something: nothing of them is deleted, and `folder` has their notes. */
export const PutAway = z.object({ id, name: z.string(), folder: z.string() });
export type PutAway = z.infer<typeof PutAway>;
/** What `GET /v1/collies` answers: those that were put away, the last first. The others are panes. */
/** An agent that a Collie can be. `why`: it cannot be taken on this PC now. `lacks`: the provider of models that the person set up for it asks for the variable `needs`, which is not set; `failed`: it did not tell. */
export const CollieAgent = z.object({ id, name: z.string(), why: z.optional(word(["not_installed", "signed_out", "lacks", "failed"], "failed")), needs: z.optional(z.string()) });
export type CollieAgent = z.infer<typeof CollieAgent>;
/** `agents`: missing from an Ovis with Claude alone. */
export const PutAways = z.object({ away: z.array(PutAway), agents: z.optional(z.array(CollieAgent)) });
export type PutAways = z.infer<typeof PutAways>;

/**
 * POST /v1/panes/:pane/aside: a question beside the conversation, which never enters it. `before`: what was asked and
 * answered there before. The answer takes as long as the agent thinks: blanks come ahead of it, and who hangs up ends it.
 */
const asked = z.string().check(z.regex(/\S/), z.maxLength(4_000));
export const AsideQuestion = z.object({ conversation: id, question: asked, before: z.array(z.object({ question: asked, answer: z.string().check(z.maxLength(32_000)) })).check(z.maxLength(20)) });
export type AsideQuestion = z.infer<typeof AsideQuestion>;
/**
 * `retold`: by one that was only told how the conversation ends. `failed`: this agent has no way for it; no conversation of
 * the pane is known; the pane is in another one by now; nobody can tell for certain which one it is in; too many are asked at once; it took too long; it gave no answer.
 */
export const AsideAnswer = z.union([z.object({ answer: z.string(), retold: z.optional(z.literal(true)) }), z.object({ failed: word(["unsupported", "no_conversation", "conversation", "unsure", "busy", "too_slow", "failed"], "failed") })]);
export type AsideAnswer = z.infer<typeof AsideAnswer>;

/** GET /v1/panes/:pane/view: whether something else stands in its terminal where the agent has its line for messages, as `/config` opens it, and whether that line has words of somebody (`draft`); 404 where nobody can tell. */
export const Viewing = z.object({ view: z.boolean(), draft: z.optional(z.literal(true)) });
export type Viewing = z.infer<typeof Viewing>;

/** GET /v1/panes/:pane/commands: what the agent does for a message that starts with `/`, or this `sign`, and one of these names; or has it anywhere, where it counts `inside`. */
const Command = z.object({ name: z.string(), about: z.string(), sign: z.optional(z.enum(["$", "@"])), inside: z.optional(z.literal(true)) });
export const Commands = z.object({ commands: z.pipe(z.array(z.unknown()), z.transform((commands) => known(Command, commands))) });
export type Commands = z.infer<typeof Commands>;

/**
 * GET /v1/panes/:pane/chat/search?words=&conversation=&before=: what somebody wrote and the agent's answers that hold these words, newest
 * first, with a little of the text around them. One answer may stop on the way: `before` goes on from there. `409 gone` where the pane is
 * in another conversation than that. `ends`: where the pages of the chat end that were looked through, newest first, as its
 * `before` takes them; the newest page has none. `end` of a find is that of the page it stands on.
 */
export const Finds = z.object({ conversation: z.string(), before: z.nullable(z.string()), ends: z.array(z.string()), finds: z.array(z.object({ entry: z.string(), end: z.nullable(z.string()), mine: z.boolean(), at: z.nullable(z.number()), lead: z.string(), words: z.string(), rest: z.string() })) });
export type Finds = z.infer<typeof Finds>;

/**
 * GET /v1/panes/:pane/files?named=: the files below its folder, or the one that `below` names, that somebody means by
 * these letters, by their paths from there, the likeliest first: 20 of them, or as many as `most` says, up to 100; `plain`: without what begins with a dot.
 * `documents`: all that are Markdown instead, up to 1000 of them, and `more` says whether there are others; an older PC then goes by the letters, and says nothing of that.
 * They come with the one that was written last first, and `changed` has their times. Behind them, without one, come those whose time a slow disk did not tell; an older PC tells none.
 */
export const NamedFiles = z.object({ files: z.array(z.string()), more: z.optional(z.boolean()), changed: z.optional(z.array(time)) });
export type NamedFiles = z.infer<typeof NamedFiles>;

/** A step of the plan an agent keeps: still open, what it does now, or done. */
export const Step = z.object({ title: z.string(), state: word(["open", "now", "done", "unknown"], "unknown"), began: z.nullable(time), ended: z.nullable(time) });
export type Step = z.infer<typeof Step>;
export const Goal = z.object({ text: z.string(), state: word(["active", "paused", "blocked", "limited", "done", "unknown"], "unknown") });
export type Goal = z.infer<typeof Goal>;
/**
 * A task that the agent of one pane gave to that of another. `out`: this pane gave it away, and `pane` has it; else that one gave it.
 * `ended`: how it ended nobody can tell. `released`: whoever gave it waits for it no longer, and the other one was left at it.
 *
 * POST /v1/panes/:pane/handed takes one back: one that was not typed yet never is.
 */
export const Handed = z.object({ id, out: z.boolean(), pane: id, agent: z.nullable(z.object({ id, name: z.string() })), title: z.string(), state: word(["sent", "runs", "asks", "done", "failed", "cancelled", "released", "ended"], "ended"), began: time, ended: z.nullable(time) });
export type Handed = z.infer<typeof Handed>;
export const TakeBack = z.object({ task: id });
/** A page that an agent has put on the web. */
export const Page = z.object({ url: z.string(), title: z.nullable(z.string()), at: z.nullable(time) });
export type Page = z.infer<typeof Page>;
/** Something that somebody asked an agent beside its conversation, and what it said, as it keeps that itself. `error`: what went wrong. */
const beside = { question: z.string(), answer: z.string(), state: word(["running", "complete", "cancelled", "error", "interrupted"], "complete"), at: time, error: z.optional(z.string()) };
export const Side = z.object(beside);
export type Side = z.infer<typeof Side>;
/** The newest first, each with what was asked after it. `more`: there are others, too many or too long to be told. */
export const Sides = z.object({ sides: z.array(z.object({ ...beside, id, title: z.nullable(z.string()), more: z.array(Side) })), more: z.optional(z.boolean()) });
export type Sides = z.infer<typeof Sides>;
/** GET /v1/panes/:pane/work, what the pane's agent has beside its answer, as its own record tells it: what runs, then what ended last, and its plan, both empty where nothing says so; with `?pages`, for which more is read, also those it has put on the web, the last one first, and with `?sides` what was asked beside the conversation. With `?steps` those that talk have their `model` and `tokens`, and while they run their `step`, for which more is read. */
export const Work = z.object({
  tasks: z.array(Task), plan: z.array(Step), pages: z.optional(z.array(Page)),
  /** What it was told to go on for by itself until it is reached. */
  goal: z.optional(Goal),
  /** For how many milliseconds it has been at its turns, `whole` where all of them are known, and how many bytes its record has, where that is a file of its own. */
  spent: z.optional(z.object({ worked: z.number(), whole: z.boolean(), bytes: z.optional(z.number()) })),
  /** What agents of this PC handed to each other here, with `?handed`. */
  handed: z.optional(z.array(Handed)),
  sides: z.optional(Sides),
});
export type Work = z.infer<typeof Work>;

/** GET /v1/panes/:pane/chat/:entry/:n?conversation= is the picture `n` of an entry that has `pictures`: a PNG, a JPEG, a GIF or a WebP. */
/** GET /v1/panes/:pane/chat/:entry?conversation=, for an entry whose `detail` is true: all a tool was given, and what it answered. */
export const Detail = z.object({ given: z.looseObject({}), answer: z.nullable(z.string()), /** `answer` is what it has said so far: it goes on, and has more to tell in a moment. */ goesOn: z.optional(z.literal(true)) });
export type Detail = z.infer<typeof Detail>;

/**
 * POST /v1/layout: a change to the tabs and to how their panes stand, for everybody who looks at this PC. The list then
 * tells what it made. With a number (`Numbered`) it may be sent again when no answer came: it is done once, and answered as
 * the first was, as long as Ovis runs on and no 1,000 others were answered since. Without one it is not to be sent again: the list says whether it was done.
 *
 *   new_tab    a shell in a tab of its own, in that folder. Without one, herdr 1 starts it where it was set to
 *              (`terminal.new_cwd`: as a rule where the pane in front works), and herdr-core where the workspace works
 *   split      a shell right of or under a pane, on herdr 1 again where that was set to, on herdr-core and as a rule in
 *              the folder of that pane. Each gets half
 *   close      ends the program in a pane, close_tab all those in a tab. Not done where others would end with them, as
 *              far as the runtime tells: herdr-core knows nothing of one on a machine it has lost, and neither checks
 *              again as it closes, so what happens in that same moment is not seen
 *   name       what a pane is called; "" gives it back the name it had by itself
 *   place_tab  a tab goes before another one of its workspace; null: behind them all
 *   order_workspaces  the workspaces stand in this order; one that is not named, after them
 *   to_workspace  a pane goes into a tab of its own in another workspace, with what runs in it. The name of its tab goes
 *              along where it was alone there. The pane keeps its id. On herdr-core it may go to the `loose` one too
 *   bring      a pane of another tab comes right of the pane `beside`, and keeps its id too
 *   put        a pane comes to that side of the pane `beside`, in its own tab or in another one, and gets `share` of the
 *              room of both, else half; with `all` every pane of its tab, as they stand. Nothing ends by it
 *   own_tab    a pane, or `all` of its tab, goes into a tab of its own in that workspace, before the tab `before` or, with
 *              null, behind them all. A tab that goes as a whole keeps its name
 *              Both say in which tab the person saw what they move (`from`), and `put` also that of the other pane (`in`):
 *              where somebody has moved one of them since, nothing is done. Only a PC that `puts` knows them
 *   swap       two panes of a tab change places
 *   share      another share for one split of a tab. `path` leads to it: false for `first`, true for `second`
 *   alone      a pane gets all of its tab, or the others are shown again
 */
/** It is typed into a shell: no letter in it means anything there. */
const Resume = z.string().check(z.regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/));
/** One word that is no option; of what a shell reads only `[…]`, which is typed so that it does not. */
export const LaunchModel = z.string().check(z.regex(/^[A-Za-z0-9][\w.:/-]{0,199}(?:\[[A-Za-z0-9]+\])?$/));
/**
 * An agent to start in the new terminal, with a `permission` and an `effort` that `Agents` has for it, or to go on with an earlier conversation: `resume` of one of `Conversations`.
 * `first`: what it is told as it starts, only to an agent that `Agents` says takes it, and to no earlier conversation. What became of it answers a `Message` with the same `request`.
 */
export const Start = z.object({ agent: id, resume: z.optional(Resume), permission: z.optional(id), model: z.optional(LaunchModel), effort: z.optional(id), first: z.optional(z.object({ request, text: z.string().check(z.regex(/\S/), z.maxLength(20_000), /* no command line has room for one */ z.refine((text) => !text.includes("\0"))) })) });
export type Start = z.infer<typeof Start>;
/** Of the new workspace or tab, where somebody gave it one. */
const GivenName = z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(80)));
/** Another run of the runtime (`Pc.run`) gives the ids of its panes out again, and does nothing that was meant for the one before. */
const run = z.optional(z.string());
export const Edge = z.enum(["left", "right", "up", "down"]);
export type Edge = z.infer<typeof Edge>;
/** Any change may have a number beside it. */
export const Numbered = z.object({ request });
export const Change = z.discriminatedUnion("do", [
  z.object({ do: z.literal("new_workspace"), folder: z.string().check(z.minLength(1)), name: GivenName, start: z.optional(Start) }),
  /** `repo`: it closes with all that hang together there, as somebody was shown them, and stays open where it works in another repository by now. */
  z.object({ do: z.literal("close_workspace"), workspace: id, repo: z.optional(id), run }),
  /** `base`: the pull request that the checkout there has to be of, as a branch may only be called the same. */
  z.object({ do: z.literal("new_tab"), workspace: id, folder: z.optional(z.string()), base: z.optional(z.string().check(z.maxLength(200))), name: GivenName, start: z.optional(Start) }),
  /** A checkout of `branch` as a workspace of its own: a new branch from `base`, or from where the main checkout is, or one that is there already. `repository`: which one inside the folder of a workspace that is in none itself. */
  z.object({ do: z.literal("new_worktree"), workspace: id, branch: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)), base: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(200))), repository: z.optional(z.string().check(z.minLength(1))), name: GivenName, start: z.optional(Start) }),
  /** Opens a checkout that is there, or answers where it is open. */
  z.object({ do: z.literal("open_worktree"), workspace: id, path: z.string().check(z.minLength(1)), repository: z.optional(z.string().check(z.minLength(1))) }),
  /** Deletes the checkout at `folder`, which somebody was shown, and closes its workspace; the branch stays. With changes in it that is refused as `dirty`, but for `force`. */
  z.object({ do: z.literal("delete_worktree"), workspace: id, folder: z.string().check(z.minLength(1)), force: z.optional(z.boolean()) }),
  z.object({ do: z.literal("split"), pane: id, to: z.enum(["right", "down"]) }),
  /** `resting`: nobody was asked. It is done only where nothing is cut off or lost by it; else it is refused, and a `Cuts` is the code. */
  z.object({ do: z.literal("close"), pane: id, resting: z.optional(z.literal(true)) }),
  z.object({ do: z.literal("close_tab"), tab: id, resting: z.optional(z.literal(true)) }),
  z.object({ do: z.literal("name"), pane: id, name: z.string().check(z.trim(), z.maxLength(200)) }),
  z.object({ do: z.literal("name_tab"), tab: id, name: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)) }),
  z.object({ do: z.literal("name_workspace"), workspace: id, name: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)) }),
  z.object({ do: z.literal("place_tab"), tab: id, before: z.nullable(id) }),
  z.object({ do: z.literal("order_workspaces"), workspaces: z.array(id) }),
  z.object({ do: z.literal("to_workspace"), pane: id, workspace: id }),
  z.object({ do: z.literal("bring"), pane: id, beside: id }),
  z.object({ do: z.literal("put"), pane: id, all: z.optional(z.literal(true)), beside: id, side: Edge, share: z.optional(z.number().check(z.gt(0), z.lt(1))), from: id, in: id, run }),
  z.object({ do: z.literal("own_tab"), pane: id, all: z.optional(z.literal(true)), workspace: id, before: z.nullable(id), from: id, run }),
  z.object({ do: z.literal("swap"), pane: id, with: id }),
  z.object({ do: z.literal("share"), tab: id, path: z.array(z.boolean()), share: z.number().check(z.gt(0), z.lt(1)) }),
  z.object({ do: z.literal("alone"), pane: id, on: z.boolean() }),
]);
export type Change = z.infer<typeof Change>;
/** What an agent that would end with a pane does: it works; it waits for an answer; nobody can say; something it started goes on, or it is to go on by itself; its conversation is not among the earlier ones that `GET /v1/conversations` finds. */
export const Cuts = z.enum(["works", "asks", "unknown", "goes_on", "not_found_again"]);
export type Cuts = z.infer<typeof Cuts>;
/** A checkout of a repository, the main one first. `gone`: its folder is not there any more. `open`: the workspace that is on it. */
export const Worktree = z.object({ path: z.string(), branch: z.nullable(z.string()), detached: z.optional(z.literal(true)), gone: z.optional(z.literal(true)), open: z.optional(id) });
export type Worktree = z.infer<typeof Worktree>;
/** GET /v1/worktrees?workspace=&repository= . Of a workspace that is in no repository, and without `repository`: the `repositories` inside its folder, by their main checkouts. */
export const Worktrees = z.object({ worktrees: z.array(Worktree), repositories: z.optional(z.array(z.object({ path: z.string(), branch: z.nullable(z.string()) }))) });
export type Worktrees = z.infer<typeof Worktrees>;

/** `GET /v1/agents`: the agents a shell on this PC finds, and what each can be started with. `takes`: also a `name` and a `model`, which an older PC leaves out without a word, and so `first`, which it takes as it starts. `models`: `GET /v1/agents/:id/models` answers its `Models`. */
export const Agents = z.object({ takes: z.optional(z.literal(true)), agents: z.array(z.object({ id, name: z.string(), permissions: z.optional(z.array(id)), efforts: z.optional(z.array(id)), models: z.optional(z.literal(true)), first: z.optional(z.literal(true)) })) });
export type Agents = z.infer<typeof Agents>;

/** `GET /v1/conversations?folder=`: the earlier conversations of a folder, the newest first. `first`: what a person said first in it, where its title says something else and that is known. `pane`: where it is open now. */
export const Conversation = z.object({ agent: z.object({ id, name: z.string() }), resume: Resume, title: z.string(), first: z.optional(z.string()), at: z.number(), pane: z.nullable(id) });
export const Conversations = z.object({ conversations: z.array(Conversation) });
export type Conversations = z.infer<typeof Conversations>;

/**
 * POST /v1/access/ended?access=NAME, by an Ovis that passes requests on for its own devices: whoever asked for the request with
 * `access=NAME` in its address may do nothing more here. What is still to be done for it is not done, also where it comes
 * only after this. 404 of an Ovis that does not know it yet.
 */

/**
 * POST /v1/stopped: starts agents that `Pc.stopped` offers, each anew in its own terminal, or offers them no more. Each
 * is started once, whoever asks: `refused` says `why` and stays offered, and of one that is `unsure` nobody knows. A start
 * can take a minute, so a device asks for one after the other; `counted`: one of the same press has started already.
 */
export const Again = z.object({ restart: id, do: z.enum(["start", "leave"]), panes: z.array(id).check(z.minLength(1)), counted: z.optional(z.literal(true)) });
export type Again = z.infer<typeof Again>;
export const Begun = z.object({ panes: z.array(z.object({ pane: id, result: word(["started", "left", "refused", "unsure"], "unsure"), why: z.optional(z.string()) })) });
export type Begun = z.infer<typeof Begun>;

/**
 * What opens the WebSocket /v1/panes/:pane/terminal, in its address. Binary frames on it are the terminal's own bytes:
 * what it prints one way, what somebody types the other, a key, a report of the mouse and a paste in brackets each whole
 * in one of them. Text frames are the words below.
 *
 *   viewer         an id this viewer makes up and keeps while it shows the terminal, over every connection it needs for that
 *   seen           how many frames of the screen it has shown so far: the binary ones, `screen` and `shown`. It comes back
 *   mark           and what it was told with the last `here`: only then do both count the same
 *   columns, rows  what it has room for. `fit`: the terminal is to have that size, "always", or "alone": where nobody
 *                  else looks when it is opened, or once the last who had it on the same terms has gone, and as long as nobody
 *                  does on the PC itself. Without it no size is wanted.
 *                  `wish`: how often it has said another word on that (ViewerWord), as the last one may be lost with its
 *                  connection
 *   history        so many lines of what is above the screen, where whoever looks keeps them (herdr-core). herdr 1 keeps them
 *                  itself for all who look, and the wheel moves them there
 *   take           from whoever has the terminal open, where the runtime gives it to one only (`end`, "taken")
 *   watches        whoever looks may do no more than that, though the PC may that passes it on
 *   packed         whoever looks can read what is printed as a zstd stream
 *   behind         nobody is at its window: until somebody is, it takes the size from nobody, neither here nor on the PC itself,
 *                  and whoever wants one has it before. With "always" it gets it with "front" or the first that is typed there;
 *                  and in either way once nobody has it any more
 */
export const TerminalQuery = z.object({
  viewer: id, seen: z.optional(z.coerce.number().check(z.int(), z.gte(0))),
  mark: z.optional(z.string().check(z.maxLength(100))),
  columns: cells, rows: cells, fit: z.optional(z.enum(["always", "alone"])), take: z.optional(z.literal("1")), watches: z.optional(z.literal("1")), packed: z.optional(z.literal("1")), behind: z.optional(z.literal("1")), company: z.optional(z.literal("1")),
  wish: z._default(z.coerce.number().check(z.int(), z.gte(0)), 0),
  history: z._default(z.coerce.number().check(z.int(), z.gte(0), z.lte(100_000)), 0),
});
export type TerminalQuery = z.input<typeof TerminalQuery>;

/**
 * What the server says there.
 *
 *   here    the first word. `goes_on`: what follows comes after the frames the viewer has seen; else a whole new screen
 *           comes, and frames are counted from 0. `typed`: so many of its bytes are typed, over all its connections. What it
 *           had sent beyond that is not, and is to be sent again. null: what the viewer knows is not of this server, as it
 *           is new or the server is. What had been sent may be typed or not, which only the person can tell from the
 *           screen, and bytes are counted from 0. `types`: whether this device may type and size it, or only look. `packed`:
 *           the bytes of all frames on this connection are one zstd stream, and each frame can be read when it comes.
 *           `console`: it is a console of Windows, and nobody says which keys its program asks for
 *   typed   so many are typed by now
 *   screen  here begins a whole new screen of this size: the terminal was opened, or its size has changed. `yours`: it has
 *           it because this viewer wants it, and not because another one does or it had it before. `theirs`: another
 *           program on the PC holds it and gives it its size, which nobody here can change meanwhile. `kept`: only its size has
 *           changed: whoever has the lines above it keeps them, as they are not sent again
 *   shown   and here it is whole. A viewer shows it in one step, and nothing flickers
 *   company whether somebody else looks at it over this server, who may type too. It is no frame, and is told after `here` and
 *           whenever it changes, to a viewer whose address asks for it. Before it was, nobody knows
 *   problem the pane is there, and its terminal cannot be opened: `why`, in English. The connection closes behind this, and the
 *           viewer comes back, as that may be mended by then
 *   end     the program is over; or the pane is not there; or somebody else has the terminal now. A connection that closes
 *           without this was lost, and the viewer comes back
 */
export const TerminalWord = z.discriminatedUnion("type", [
  z.object({ type: z.literal("here"), mark: z.string(), typed: z.nullable(z.number()), goes_on: z.boolean(), types: z.boolean(), packed: z.optional(z.literal(true)), console: z.optional(z.literal(true)) }),
  z.object({ type: z.literal("typed"), bytes: z.number() }),
  z.object({ type: z.literal("screen"), columns: z.number(), rows: z.number(), yours: z.boolean(), theirs: z.optional(z.literal(true)), kept: z.optional(z.literal(true)) }),
  z.object({ type: z.literal("shown") }),
  z.object({ type: z.literal("company"), is: z.boolean() }),
  z.object({ type: z.literal("problem"), why: z.string() }),
  z.object({ type: z.literal("end"), why: word(["exited", "gone", "taken", "ended"], "ended") }),
]);
export type TerminalWord = z.infer<typeof TerminalWord>;

/**
 * What a viewer says there.
 *
 *   seen   how many frames of the screen it has shown, as in the address. Once more than 256 KiB have come beyond what it has
 *          seen, nothing more comes until it has; and so much again where it was so far behind that a whole new screen begins
 *   size   what the viewer has room for now. The terminal gets that size too where it has the one of this viewer. With `wish`
 *          it is to have it from now on, whoever looks, until the viewer leaves or says "own", or another one that wants a
 *          size types, presses the mouse or says so. By looking alone, or by typing alone, nobody changes it
 *   own    this viewer wants no size any more
 *   alone  it wants the one it has only as long as nobody looks on the PC itself: for a viewer that nobody uses just now
 *   front  somebody is at its window now, which was "behind" when it connected
 *   there  asks a PC that has been quiet for long whether it is there. `typed` is the answer
 *   looks  the colours here and the pixels of a cell, for a program that asks: it is told those of who typed last, where
 *          the runtime knows how
 */
const colour = z.string().check(z.regex(/^#[0-9a-f]{6}$/i)), pixels = z.int().check(z.gte(1), z.lte(1_000));
export const ViewerWord = z.discriminatedUnion("type", [
  z.object({ type: z.literal("seen"), frames: z.int() }),
  z.object({ type: z.literal("size"), columns: cells, rows: cells, wish: z.optional(z.int()) }),
  z.object({ type: z.enum(["own", "alone"]), wish: z.int() }),
  z.object({ type: z.enum(["front", "there"]) }),
  z.object({ type: z.literal("looks"), text: colour, back: colour, cursor: colour, cell: z.tuple([pixels, pixels]) }),
]);
export type ViewerWord = z.infer<typeof ViewerWord>;

/** The room a window has for a web page: a side of it in pixels as a page counts them, and how many of the screen's own go into one of them across. Also as an address says it. */
const side = z.coerce.number().check(z.int(), z.gte(1), z.lte(4_000)), sharpness = z.coerce.number().check(z.gte(0.1), z.lte(10));

/**
 * What opens the WebSocket /v1/panes/:pane/browser, in its address: the web page beside the pane, in a browser on the PC
 * that has none of the person's own sign-ins. The pane's agent has it, or a person, never both, and nobody has to say whose
 * turn it is: a person has it with the first thing that they do there. Each binary frame on it is
 * a picture of what the page shows, a JPEG or WebP, in place of the one before. Text frames are the words below. It is for a window
 * of Ovis, and refuses an agent; a program on the PC that forges a window's request is not told apart from one.
 *
 * A page may open windows, as one does for a sign-in. The newest of them stands in front of it until it closes: what is said
 * below of the page is then of that one, and what is done here is done there. What somebody presses, turns or writes is meant
 * for the one that they saw as they began it, and says which that was (`front`). It is done there, and nowhere once another one
 * stands in front, nor is a press once another page has come there (`document`); what they have begun goes on and ends in that one.
 *
 *   viewer    as with a terminal: one whose connection was lost keeps its place for a while
 *   width, height, sharpness  the room it has. The page gets that of the window which was opened last, or used last. Any
 *             other one shows all of it all the same, smaller or larger. With no window left the agent has 1280 by 800.
 *             All three are left out by who only looks on, as a phone: it is told and shown all, and the page keeps the size it has
 *   hidden    nobody sees it yet, as it is behind another tab: a page that Ovis is to open again (`reopened`) waits for `visibility`
 *   watches   whoever looks may do no more than that, though the PC may that passes it on
 */
export const BrowserQuery = z.object({ viewer: id, width: z.optional(side), height: z.optional(side), sharpness: z.optional(sharpness), watches: z.optional(z.literal("1")), hidden: z.optional(z.literal("1")) })
  .check(z.refine(({ width, height, sharpness }) => new Set([width, height, sharpness].map((one) => one === undefined)).size === 1));
export type BrowserQuery = z.input<typeof BrowserQuery>;

/**
 * What the server says there.
 *
 *   page    the first word, and again whenever it is another one: the page as it is now, null where the pane has none.
 *           `wide`: so many pixels it has across, whatever the picture has.
 *           `url` is "" until it has come to its first address. `taken`: a person has it, and no agent can do anything
 *           there or see it. `driven`: an agent has it otherwise; without that nobody does.
 *           `shared`: whatever a person does there makes it theirs, and its agent has it again once they have left it alone for some seconds,
 *           or say something to it. An older PC does not say so: there they `take` it first, and have it until they `give` it back.
 *           `waits`: the agent is to go on there, and waits until they have left it alone
 *           `other`: then the agent that is in the pane by now is not known for the one that left it there, which alone goes on in it.
 *           `reason`: what that agent asks the person to do there, in words of its own, as it handed the page over.
 *           `pictured`: the address that the pictures after this word are still of, where the page has another one by now.
 *           `document`: what they are of, by a name that is another one whenever a page has come, also the same one anew.
 *           `front`: the name of what stands in front, the page itself or a `window` that it opened. `blank`: that has drawn
 *           nothing yet, as it takes long to come, and what the last picture showed is not in front any more. `dialog`: that
 *           it or a window of it has open, and stands still in until whoever has the page answers: what a script `says` with
 *           `alert`, or asks with `confirm` or `prompt`, whose field has that `value` at first; or, as `leave`, whether it may
 *           be left though something written there may be lost. `from`: the site it is of, "" where that has none
 *           `pick`: what the field that a person has pressed there, or a key, would open: of a `list` its `options`, each
 *           under the name of its `group` if it has one and not to be had if it is `off`, and how many `more` it has than
 *           those; else what an `input` of that type has, with its bounds. No picture shows it, as they do a list of which
 *           several can be chosen, so whoever has the page is to see it over them: at `x` and `y`, `width` by `height`, all as
 *           parts of the picture from its left and its top. `value` is what the field has now, and in a list the place of
 *           that option from 0 on, or "". It goes with whatever else somebody does in the page
 *           `file`: what a field asks for in a page where no agent is at work, or in a window of it, whichever stands in front, on the
 *           site it is `from`: of the kinds that it `takes`, as `accept` names them for an `input`, or of any; as `many` as
 *           there are, or one; or a whole `folder`. It goes with whatever else they do where that field is, which gets none
 *           then, and stays while a window comes in front of it or a dialog opens. Of several it is the first
 *           `note`: what it did last that no picture shows. It is `saving` the file of that `name`; has `saved` it in that `folder` of
 *           the PC, under a name beside its own where there was one (no `folder`: where the person's own Chrome puts its files, on its
 *           computer); or has not: it was `unsaved`, or too `large`, or too `many` were begun at once. Or it was refused another of
 *           its `windows`. `most`: so many bytes, files or windows it may. `anew`: the browser has a new profile on the PC, and
 *           whoever was signed in to a site there signs in once more. `reopened`: Ovis was started again on the PC and has opened the
 *           page anew where it was, without what was written there.
 *           It stays until somebody has `read` it, or goes on in the page some time after, and is told whoever has that
 *           `chrome`: it is in the person's own Chrome, on the computer of that name, with what they are signed in to there; `away` while that does not answer
 *           `ended`, beside a `page` that is null: why the last one is over that was in that Chrome, where nobody has ended it here
 *           `uses`: whether this device may use it. One that may only watch gets no picture, no dialog, no pick, no file and no note. While a
 *           person has the page it hears that and the `reason`, and nothing of where the page is, how it comes, or a
 *           `window` of it. `shape`: of the mouse where that was last in a page where no agent is at work, as CSS names it
 *           (`cursor`); without it the usual one
 *           `tabs`, beside the `page`: all that are open beside the pane, in their order, for who `uses` them. An older PC tells none, and has
 *           one alone. `on`: the one that `page` is of. `agent`: one is at work in it. `asks`: it waits there for the person
 *   failed  what this viewer asked for last could not be done: no `browser` starts on the PC, or not the one of that `name`, it is `full`, as it keeps
 *           only so many pages at a time, that is no `address` of a web page, or the page or its pane is `gone`. Or it is
 *           `stuck`: the page has not answered for so long, and so much waits for it, that nothing more is taken just now. `file`: the
 *           page has none of the files that this viewer gave for the `file` of that id, which an older PC does not name. `chrome`:
 *           the person's own Chrome is not reached just now. `near`: that is an Ovis, which it does not open
 *   copied  the answer to the `copy` with its number `n`: "" where nothing is marked, null where that could not be read, as it
 *           is longer than a `text` may be or stands in a frame of another site
 *   act     what the page's agent does there, told as it begins and again with the same `n` once more is known of it, before
 *           the picture that shows what came of it. `ends`: it is over; `stopped` is one cut short, as a person took the
 *           page or its agent gave it up. `why` it failed: there is no such element (`missing`), it is `hidden`, or `covered` by another one, the page did
 *           not come (`unloaded`) or a `dialog` is open. `box`: of the element, all as parts of the picture from its left and its
 *           top, and without a size where only a point is known. `moved`: the page was scrolled to bring it into view, so that the
 *           picture before is of another place. `seen`: a few boxes of what an agent has before it that reads the whole page.
 *           `name`: the element's own, the key's, or the site that it goes to. `chars`: so many letters are typed. What they are
 *           is never told, and of a `secret` field, as for a password, a code or a card, or one that cannot be asked, neither how
 *           many nor its name: only where it is. `front` and `document`: what the boxes are of, by the names that `page` has for these. `at`: by the
 *           clock of the PC. It is told whoever `uses` the page alone, and nothing of what a person does there is one
 *   acts    the last ten of the page, to whoever comes later or to whom another page is shown. They are
 *           gone with the page
 */
const PageDialog = z.object({ id, kind: word(["alert", "confirm", "prompt", "leave"], "confirm"), from: z.string(), says: z.string(), value: z.optional(z.string()) });
const PagePick = z.object({
  id, kind: word(["list", "date", "time", "datetime-local", "month", "week", "color", "text"], "text"), x: z.number(), y: z.number(), width: z.number(), height: z.number(),
  value: z.string(), min: z.optional(z.string()), max: z.optional(z.string()), step: z.optional(z.string()),
  options: z.optional(z.array(z.object({ label: z.string(), group: z.optional(z.string()), off: z.optional(z.literal(true)) }))), more: z.optional(z.int()),
});
const PageFile = z.object({ id, from: z.string(), takes: z.optional(z.string()), many: z.optional(z.literal(true)), folder: z.optional(z.literal(true)) });
const PageNote = z.object({ id, kind: word(["saving", "saved", "unsaved", "large", "many", "windows", "anew", "reopened", "near", "warned"], undefined), name: z.optional(z.string()), folder: z.optional(z.string()), most: z.optional(z.number()) });
const Box = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
export const PageAct = z.object({
  n: z.int(), at: z.number(), kind: word(["read", "screenshot", "click", "hover", "select", "type", "press", "scroll", "navigate", "close-window", "answer-dialog", "give-files"], undefined),
  ends: z.optional(word(["done", "failed", "stopped"], "done")), why: z.optional(word(["missing", "hidden", "covered", "unloaded", "dialog"], undefined)),
  box: z.optional(Box), moved: z.optional(z.literal(true)), seen: z.optional(z.array(Box)), name: z.optional(z.string()), chars: z.optional(z.int()), secret: z.optional(z.literal(true)),
  across: z.optional(z.number()), down: z.optional(z.number()), front: z.optional(z.string()), document: z.optional(z.string()),
});
export type PageAct = z.infer<typeof PageAct>;
/** Why a page is over that was in the person's own Chrome: `there` somebody has closed it or let go of it, that Chrome was `closed`, it was `away` for too long, the page had come to an Ovis (`near`), or Chrome `warned` of the site and let nobody on. */
export const PageEnded = z.object({ chrome: z.string(), browser: z.optional(z.string()), why: word(["there", "closed", "away", "near", "warned"], "there") });
export type PageEnded = z.infer<typeof PageEnded>;
/** One of the pages beside a pane, or a window of one that no agent is at work in. */
export const PageTab = z.object({ id, url: z.string(), title: z.string(), on: z.optional(z.literal(true)), agent: z.optional(z.literal(true)), asks: z.optional(z.literal(true)) });
export type PageTab = z.infer<typeof PageTab>;
export const BrowserWord = z.discriminatedUnion("type", [
  z.object({ type: z.literal("page"), uses: z.boolean(), page: z.nullable(z.object({ url: z.optional(z.string()), title: z.optional(z.string()), pictured: z.optional(z.string()), wide: z.optional(z.number()), document: z.optional(z.string()), loading: z.boolean(), back: z.boolean(), forward: z.boolean(), shared: z.optional(z.literal(true)), taken: z.boolean(), waits: z.optional(z.literal(true)), driven: z.boolean(), other: z.optional(z.literal(true)), reason: z.optional(z.string()), shape: z.optional(z.string()), front: z.optional(z.string()), window: z.optional(z.literal(true)), dialog: z.optional(PageDialog), pick: z.optional(PagePick), file: z.optional(PageFile), note: z.optional(PageNote), blank: z.optional(z.literal(true)), chrome: z.optional(z.object({ name: z.string(), browser: z.optional(z.string()), away: z.optional(z.literal(true)) })) })), tabs: z.optional(z.array(PageTab)), ended: z.optional(PageEnded) }),
  z.object({ type: z.literal("failed"), why: word(["browser", "full", "address", "gone", "stuck", "file", "chrome", "near", "failed"], "failed"), file: z.optional(z.string()), name: z.optional(z.string()) }),
  z.object({ type: z.literal("copied"), n: z.int(), text: z.nullable(z.string()) }),
  z.object({ type: z.literal("act"), act: PageAct }),
  z.object({ type: z.literal("acts"), acts: z.array(PageAct) }),
]);
export type BrowserWord = z.infer<typeof BrowserWord>;

/**
 * What a viewer says there. In a page that no person has, and that is not `shared`, only `take`, `close`, `read` and, where nobody has it, `open` do something. In one
 * that is, whatever somebody begins there makes it theirs; a mouse without a button down begins nothing, and goes over it only while no agent is at work there. `front`, where a word has it:
 * what they had before them as they did that, by its name in `page`: that whose picture was drawn by then, and not only
 * received. For a word that an input method writes it is what they had before them as they began that. It is done there, and
 * nowhere where another one stands in front by now. Without it, as an older client says it, whatever stands there is meant.
 *
 *   open      goes to that address, in a page of its own where the pane has none or one that nobody has, which stays behind
 *             it: that one a person has from its beginning. `chrome`: in that one of `Pc.chromes`, or with null in Ovis's
 *             browser; a page of theirs that is in another one closes for it. Without it the page stays in the one that it is in
 *             `tab`: "new" opens it beside all that are there, whoever has those
 *   show      that one of the `tabs` is the `page` from now on, for all who look on
 *   close_tab that one of the `tabs` closes, unless an agent has it
 *   use       they are about to do something there, as to send it elsewhere, which `open` does only in a page that is theirs. A PC that does not
 *             know it has no page that is `shared`
 *   take      a person has the page from now on, until they give it back. What its agent does just then ends there
 *   give      its agent has it back. One that a person opened is offered to the agents of the PC, and goes on as it is
 *   close     the page ends, whoever has it
 *   close_window  that `window` of the page closes, by its name, and no other that has come in front of it since
 *   answer    what they say to the `dialog` of that `id`, if it is the one that is open still: `accept` is its OK, or that the
 *             page may be left. `text` for a prompt
 *   pick      what they choose in the `pick` of that `id`, as a `value` is told there. A list is closed with it. A date can be
 *             changed further until it is closed too: with no `value`
 *   files     gives the `file` of that `id` those of the PC at these paths, each as a pane names one or as POST
 *             /v1/panes/:pane/browser/pieces has answered it; with none the page gets none
 *   read      somebody has read the `note` of that `id`
 *   pointer   the mouse, at that part of the picture from its left and its top. `buttons` are down by then; `button` went
 *             down or up, as one of so many `clicks` in a row. All of it as a browser tells it. `document`, as one goes down:
 *             what the picture was of, by its name in `page`. Once another page has come, neither that press nor its end does
 *             anything there. Without it, as an older client says it, whatever is there is pressed
 *   wheel     at that part of the picture, so many pixels of the page `across` and `down`
 *   key       by its `key`, its `code` and its `number` (`keyCode`), as a browser tells them. `held` with it: without what
 *             only made another letter of it, as AltGr does. `command` is the key for shortcuts, ⌘ on a Mac and else Ctrl,
 *             whichever this PC has. `mac`: on the keyboard of a Mac, where ⌘ and ⌥ do something else with an arrow or
 *             Backspace than Ctrl and Alt do elsewhere. `again`: it is down still
 *   composing what somebody writes with an input method, as it is so far; "" where they give it up. `text` ends it
 *   text      as it was written with one, or pasted
 *   copy      asks for the text that is marked there, by a number `n` of its own. What is done after it waits for that: it is
 *             read before it is cut
 *   size      the room there is now
 *   seen      how many pictures of this connection it is done with. As many are on their way at a time as the line takes, two
 *             at first, and the next one is the newest there is by then. `stood`: the last of them waited behind another one
 *             here for longer than the window takes to draw, so it came too early
 *   there     asks a PC that has been quiet for long whether it is there: `page` is the answer
 */
const part = z.number().check(z.gte(0), z.lte(1)), far = z.number().check(z.gte(-10_000), z.lte(10_000)), held = z.optional(z.array(z.enum(["alt", "ctrl", "shift", "command"])).check(z.maxLength(4)));
const named = z.string().check(z.minLength(1), z.maxLength(32)), its = z.string().check(z.maxLength(100)), front = z.optional(its);
export const BrowserInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("open"), url: z.string().check(z.minLength(1), z.maxLength(2_048)), chrome: z.optional(z.nullable(its)), tab: z.optional(z.literal("new")) }),
  z.object({ type: z.enum(["use", "take", "give", "close", "back", "forward", "reload"]) }),
  z.object({ type: z.enum(["show", "close_tab"]), tab: its }),
  z.object({ type: z.literal("close_window"), window: its }),
  z.object({ type: z.literal("answer"), dialog: its, accept: z.boolean(), text: z.optional(z.string().check(z.maxLength(100_000))) }),
  z.object({ type: z.literal("pick"), pick: its, value: z.optional(its) }),
  z.object({ type: z.literal("files"), file: its, files: z.array(z.string().check(z.minLength(1), z.maxLength(4_096))).check(z.maxLength(MOST_GIVEN)) }),
  z.object({ type: z.literal("read"), note: its }),
  z.object({ type: z.literal("copy"), n: z.int(), front }),
  z.object({ type: z.literal("pointer"), do: z.enum(["move", "down", "up"]), x: part, y: part, button: z._default(z.int().check(z.gte(0), z.lte(4)), 0), buttons: z.int().check(z.gte(0), z.lte(31)), clicks: z._default(z.int().check(z.gte(0), z.lte(1_000)), 0), held, front, document: z.optional(its) }),
  z.object({ type: z.literal("wheel"), x: part, y: part, across: far, down: far, held, front }),
  z.object({ type: z.literal("key"), do: z.enum(["down", "up"]), key: named, code: z.string().check(z.maxLength(32)), number: z.int().check(z.gte(0), z.lte(255)), held, mac: z.optional(z.literal(true)), again: z.optional(z.literal(true)), front }),
  z.object({ type: z.enum(["text", "composing"]), text: z.string().check(z.maxLength(100_000)), front }),
  z.object({ type: z.literal("size"), width: side, height: side, sharpness }),
  z.object({ type: z.literal("visibility"), hidden: z.boolean() }),
  z.object({ type: z.literal("seen"), frames: z.int(), stood: z.optional(z.literal(true)) }),
  z.object({ type: z.literal("there") }),
]);
export type BrowserInput = z.input<typeof BrowserInput>;

/** Why a Chrome of the person's own is not reached: its computer takes no key of this PC's (`key`), is one this PC does not know (`unknown`), does not answer (`silent`), is there but its remote login does not answer (`login`), forwards no port (`port`), or has a system Ovis cannot do this on (`system`); there is no Chrome there (`none`), nobody at its screen (`screen`), or it does not answer (`closed`); its extension was taken off (`without`), is too old (`old`) or newer than this Ovis (`newer`); the person ended it there (`refused`), or pressed nothing for long (`late`). */
export const CHROME_WHYS = ["key", "unknown", "silent", "login", "port", "system", "none", "screen", "closed", "without", "old", "newer", "refused", "late", "other"] as const;
/**
 * A Chrome of the person's own, on the computer `name`, or another `browser` that is made of it, by its name. While they connect it: Ovis is on its way to that computer (`reaching`), waits there for
 * Microsoft's extension (`extension`) or for the press that lets it in (`allow`), or has given up (`stopped`). Once it is connected: `ready`, or
 * `away` where it was not reached the last time. `profile`: which of its profiles it is, as it is called there, where it has more
 * than one. `panes`: those whose agents the person has let into it. `comes`: it comes here by itself, wherever it is, by Ovis's own extension.
 * `paused`: no agent may use it for now, though it is connected and each of those stays let in. `always`: any agent may, and nobody is asked. An
 * older PC cannot do these, and does not say them.
 */
export const OwnChrome = z.object({ id, name: z.string(), browser: z.optional(z.string()), is: word(["reaching", "extension", "allow", "stopped", "ready", "away"], "away"), why: z.optional(word(CHROME_WHYS, "other")), profile: z.optional(z.string()), panes: z.array(id), comes: z.optional(z.literal(true)), paused: z.optional(z.boolean()), always: z.optional(z.boolean()) });
export type OwnChrome = z.infer<typeof OwnChrome>;
/** Those of a PC, undefined where it knows of none. */
export const chromesIn = (of: Pc | undefined): OwnChrome[] | undefined => of?.chromes && known(OwnChrome, of.chromes);

/**
 * GET /v1/chromes: the computers that may have it, and by which `at` this PC gets there: itself (`here`), where it has a Chrome, and those that
 * it reaches by its own SSH, of which that is not known. Each stands there once, with the other names it has in its `detail`, and first
 * those that are known to be `on` now. `extension`: one with Ovis's own extension may come here by itself, too (`offer`).
 * `browsers`: those that can be connected there, by which `id` one `begin`s, and their names; an older PC knows Chrome alone and says none.
 */
export const ChromeComputers = z.object({ computers: z.array(z.object({ at: z.string(), name: z.string(), detail: z.nullable(z.string()), here: z.optional(z.boolean()), on: z.optional(z.boolean()) })), extension: z.optional(z.literal(true)), browsers: z.optional(z.array(z.object({ id, name: z.string() }))) });
export type ChromeComputers = z.infer<typeof ChromeComputers>;
/**
 * POST /v1/chromes, of whoever may use this PC: `begin` connects the Chrome of the computer `at`, or that `browser` of it, and answers with its `ChromeBegun`; what is
 * waited for there `Pc.chromes` tells. `again` goes on with one that was given up. `leave` ends one, and closes every tab that Ovis opened
 * there; `forbid` takes from the agent of a pane that it may use it. `pause` keeps all agents out until `resume`, and closes nothing. `always` lets
 * any agent in from then on, and `asks` has the next ones ask again. `offer` answers with a `ChromeOffer`: for a while the Chrome in which a
 * person has this PC's own page open may connect itself. `withdraw` of it ends that before it is used, and ends no Chrome that has come by it.
 */
export const ChromeChange = z.discriminatedUnion("do", [z.object({ do: z.literal("begin"), at: z.string().check(z.minLength(1), z.maxLength(300)), browser: z.optional(z.string().check(z.maxLength(32))) }), z.object({ do: z.enum(["again", "leave", "withdraw", "pause", "resume", "always", "asks"]), chrome: id }), z.object({ do: z.literal("forbid"), chrome: id, pane: id }), z.object({ do: z.literal("offer") })]);
export type ChromeChange = z.infer<typeof ChromeChange>;
export const ChromeBegun = z.object({ chrome: id });
export type ChromeBegun = z.infer<typeof ChromeBegun>;
/** How that Chrome is called once it is here; what stands behind the address of the page while its person presses the extension there; the code that both of them show; and for how many ms it is good. */
export const ChromeOffer = z.object({ chrome: id, hash: z.string(), code: z.string(), ms: z.number() });
export type ChromeOffer = z.infer<typeof ChromeOffer>;

/**
 * POST /v1/pages: what the pages of `Pc.pages` are, for whoever may use them. A browser says of a POST which page asks, and
 * without that this one is refused, as the line above is: an agent of the PC is told nothing of a page that a person has.
 */
export const HeldPages = z.object({ pages: z.array(z.object({ id, url: z.string(), title: z.string() })) });
export type HeldPages = z.infer<typeof HeldPages>;

/**
 * GET /v1/files?path=&pane=: a folder's entries as this in JSON, a file as its bytes with its `ETag`, no file as JSON; a
 * path that begins nowhere is from the folder of the pane. `Allow` names PUT where the file may be edited from this pane.
 * `Range` asks for a part, as it must of a text too long to show (413), and `&download` for a file to keep. The `size` in
 * `Content-Disposition` is that of all of it: a long one comes without a length, as it stops where the device loses its access. The type of a
 * text says how its letters are written; one that is not UTF-8 is a text only with `&letters=any`, and is not edited. With the `ETag` of a file or a folder as
 * `If-None-Match` the answer is a 304 while it is the same: for a folder, while the same names stand in it.
 * `&page` asks for an HTML file as it is drawn: what it shows from its own folder is put into it, and a film that is too large
 * for that has an address on this PC, where it plays for whoever asked.
 *
 * Where there is none, `error.files` has what may be meant, ten at most: what is written so with its letters taken apart,
 * as a Mac does, or with `&named=`, the path as an agent wrote it, the files below the pane's folder that end in it, or else
 * those below the folder that the agent keeps for its conversation beside the project; `error.more` says that there are more of them. With `&meant`, as for a picture in a text, one that is alone is
 * answered itself.
 *
 * PUT, with the new text as the body, writes a file only with the `ETag` it was read with as `If-Match`, and answers its
 * new `ETag`; 412 says that it has changed since, and with which `ETag`: nothing was written. With `If-None-Match: *` it
 * makes an empty file, or with `&folder` a folder, and those on the way to it (201), or says that the name is taken (409).
 * Of a machine that herdr-core reaches files and folders are only read, by the Ovis that runs there: 424 says why none could be asked. Where nothing is there it names no others, whatever `named` and `meant` ask for.
 * `Allow` names PUT for a folder in which this may be done. A folder for new work is made without a pane, and `Allow` of one read without a pane says whether it may.
 */
export const Folder = z.object({
  /** Where it really is. */
  path: z.string(),
  /** Folders first, each by name; `cut`: there are more. */
  entries: z.array(z.object({ name: z.string(), folder: z.boolean(), size: z.number(), changed: time })),
  cut: z.boolean(),
});
export type Folder = z.infer<typeof Folder>;

/**
 * GET /v1/panes/:pane/changes: the files of the pane's Git repository that are not as in its last commit, or with
 * `?of=branch` as where its branch left the main one; what is not committed counts in both. `?of=staged`: what the next
 * commit would take, and `?of=commits&base=&head=` what lies between two of them, the last one where no `head` is named.
 *
 * `?of=branch&base=` compares with where it left that branch or commit instead. `?branches` answers with `Branches`; an
 * older PC knows neither, and answers with the changes.
 *
 * With `?from=&path=`, and `&was=` for a renamed one, what changed in one of them since the commit `from`, or from there
 * to `&to=`, as Git writes it, in plain text. One that is `new` has no such text: all of the file is.
 */
export const Changes = z.object({
  /** The repository's folder, which every `path` begins in. */
  root: z.string(),
  /** null where no branch is checked out. */
  branch: z.nullable(z.string()),
  /** What the branch is compared with; null for the last commit. */
  main: z.nullable(z.string()),
  from: z.string(),
  /** The commit it is compared with, or `staged`; not there where that is the files themselves. An older PC knows only those. */
  to: z.optional(z.string()),
  /** By path. `new`: Git does not know the file yet. `now` is another one once the file is another one. The lines `added` and `removed`, null where Git does not count them. */
  files: z.array(z.object({ path: z.string(), was: z.nullable(z.string()), what: word(["new", "added", "changed", "renamed", "deleted", "conflict"], "changed"), added: z.nullable(z.number()), removed: z.nullable(z.number()), now: z.optional(z.string()) })),
  /** There are more. */
  cut: z.boolean(),
});
export type Changes = z.infer<typeof Changes>;

/** The branches a pane's one can be compared with, those of a remote with its name before them, the one with the last commit first: up to 200. */
export const Branches = z.object({ branches: z.array(z.string()) });
export type Branches = z.infer<typeof Branches>;

/**
 * GET /v1/awake: whether this PC is kept from falling asleep by itself while an agent works there or somebody uses Ovis on a
 * device, as the settings `keepAwake` and `keepAwakeOnBattery` have it. 404: nothing does that on a PC of this kind.
 * `battery`: it has one. `is`: it `holds` now, it `rests` as nobody needs it, it sleeps as usual on `battery`, or its system
 * `refused` it. `working`: so many agents are at work.
 */
export const Awake = z.object({ battery: z.boolean(), is: word(["off", "rests", "holds", "battery", "refused"], "rests"), working: z.number() });
export type Awake = z.infer<typeof Awake>;

/** GET /v1/load: what the PC has to do now, null for what it cannot tell. Sizes are in bytes, `cpu` is from 0 to 1. */
export const Load = z.object({
  cpu: z.nullable(z.number()), cores: z.number(),
  memory: z.nullable(z.object({ used: z.number(), size: z.number() })),
  /** How many programs waited for a core, on average over 1, 5 and 15 minutes. */
  waiting: z.nullable(z.array(z.number())),
  /** When it was started. */
  since: time,
  disks: z.array(z.object({ path: z.string(), used: z.number(), size: z.number() })),
});
export type Load = z.infer<typeof Load>;

/**
 * GET /v1/updates: newer versions of installed agent programs on this PC (`?fresh=1` checks again when the card is
 * opened). Only a device that may drive this PC asks or runs one.
 * POST /v1/updates `{ agent }`: runs this PC's own fixed update command for that agent, never text from the client.
 */
export const AgentUpdate = z.object({
  id, name: z.string(), installed: z.string(), latest: z.string(),
  /** Absent when Ovis can run the update itself or no single command is known to work; otherwise the command to copy. */
  command: z.optional(z.string()),
  /** Why Ovis cannot run it itself: `no_rights` for an unwritable install folder, `managed` for a package manager or app. */
  why: z.optional(z.enum(["no_rights", "managed"])),
  /** State of an update that somebody started here. */
  state: z.optional(z.enum(["waiting", "running", "done", "failed"])),
  /** Short plain sentence when `state === "failed"`. */
  error: z.optional(z.string()),
  /** Last lines of the updater's output when `state === "failed"`. */
  tail: z.optional(z.string()),
});
export type AgentUpdate = z.infer<typeof AgentUpdate>;
export const AgentUpdates = z.object({
  updates: z.array(AgentUpdate),
  /** True while the PC is refreshing release information in the background; the client asks once more shortly. */
  stale: z.optional(z.literal(true)),
});
export type AgentUpdates = z.infer<typeof AgentUpdates>;
export const RunAgentUpdate = z.object({ agent: id });

/**
 * GET /v1/notices?age=…: what whoever uses this PC ought to know, for the device that asks. `age`: for how many
 * milliseconds its page has been open. One that the PC knows as no device, only by its token or a login, hears of those let in since.
 *
 *   open      whoever reaches this address of it on its network can type into every pane: no device is paired and no token set
 *   devices   those that were let in and nobody has looked at yet. Somebody did, for every device, once their id went to today's
 *             POST /api/devices/joins/seen. `by`: the device it was allowed on
 *   waits     a Tailscale device that was removed here asks to be let in again. Only this PC's own window hears of it,
 *             and answers it in today's Ovis
 *   relay     Ovis's relay lets this PC's devices in no longer, or will not `from` then on: nobody is signed in on this
 *             PC, its account does not have it, or has as many PCs or as much data as it may.
 *             "other": nobody can tell just now, and what was put away of it stays so
 *   version   a newer Ovis can be put on it, by who may type here. Whatever puts it on is asked for elsewhere
 */
export const Notices = z.object({
  open: z.optional(z.string()),
  devices: z.array(z.object({ id, name: z.string(), at: time, by: z.optional(z.string()) })),
  waits: z.optional(z.object({ id, name: z.string() })),
  relay: z.optional(z.object({ why: word(["sign_in", "not_listed", "pcs", "data", "other"], "other"), from: z.optional(time) })),
  version: z.optional(z.object({ id, name: z.nullable(z.string()) })),
});
export type Notices = z.infer<typeof Notices>;

// ── Alerts, of a device that does not show Ovis now ──────────────────────────────────────────────────────────────────

/** What a device speaks, as `en`. One that is newer than its PC may speak what that has no words for: it hears English then. */
const language = z.string();
/** What a device wants to hear of. `long`: only of a turn that worked for a minute or more. `workers`: also of an agent whose finish another agent has heard of (`Pane.finish`). `off`: the PCs it wants to hear nothing of, each by its `server` or its name; one that leaves this out hears of the PC alone that it asks. */
export const AlertWishes = z.object({ questions: z.boolean(), permissions: z.optional(z.boolean()), finished: z.enum(["off", "long", "always"]), failed: z.boolean(), workers: z.optional(z.boolean()), off: z.optional(z.array(z.string())) });
export type AlertWishes = z.infer<typeof AlertWishes>;

/**
 * POST /v1/here, without a body: somebody uses Ovis on this device now. Said again every 30 seconds while that is so, as
 * alerts wait meanwhile. `?page=` tells the pages apart, by any word of their own: DELETE of the same address says that this
 * one is out of sight.
 *
 * GET /v1/alerts: the key to subscribe with (`applicationServerKey`). With `?endpoint=` of a device, `refused` tells that its
 * push service did not take the last alert to it, and would not take it later.
 */
export const AlertKey = z.object({ key: z.string(), refused: z.optional(z.literal(true)) });
export type AlertKey = z.infer<typeof AlertKey>;

/**
 * PUT /v1/alerts, what the browser's PushSubscription has, and again whenever something of it changes. 410: its push
 * service has given this address up, subscribe anew. DELETE /v1/alerts?endpoint= ends it. `over`: the device takes an alert back
 * when it is told that it is over; one that must show whatever it is sent leaves this out. `pages`: a person can use the page beside
 * a pane on it.
 */
export const AlertDevice = z.object({ endpoint: z.string(), keys: z.object({ p256dh: z.string(), auth: z.string() }), language, wishes: AlertWishes, over: z.optional(z.boolean()), pages: z.optional(z.boolean()) });
export type AlertDevice = z.infer<typeof AlertDevice>;

/**
 * What a push carries, readable for the device alone. `call` replaces the one with the same `tag`. `mark` says what it is for, and
 * is the same as long as that waits, so that a page can close one that is over: `finished`, `failed`, `page` with the time at which
 * that was handed over, or of a `question` what `askedIn` makes of it (plain.ts). `pc`: its pane is on that one of `Pc.others`. Its
 * `buttons` answer the `question` with one option each, as by POST /v1/panes/:pane/answer; there are some only where the text says
 * all that it is about. `page`: it waits in the page beside the pane, which its agent handed over. `over` takes back the call with
 * this `tag` and `mark`, as it was answered elsewhere. `language` is for the device's own words.
 */
export const Alert = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("call"), language, tag: z.string(), mark: z.string(), pc: z.optional(id), pane: id, title: z.string(), text: z.string(), question: z.optional(id), page: z.optional(z.literal(true)), buttons: z.optional(z.array(z.object({ option: id, label: z.string() }))), since: z.optional(z.number()) }),
  z.object({ kind: z.literal("over"), language, tag: z.string(), mark: z.string() }),
]);
export type Alert = z.infer<typeof Alert>;

/**
 * POST /v1/counts, what a page tells for the anonymous counts, by the names in counted.ts: what was used and shown there
 * since it told last; that it was `opened` or looked at again, on which kind of screen, as today's client names it; that the
 * notice of the counts was `seen` on it, by the number of its words; or that somebody turned them `off`. A device that may
 * only watch tells only the second, and hears a `since` of null. Every request that is counted says with `x-ovis-screen` from how wide a window it
 * comes, `narrow` (640 pixels at most) or `wide`; without it nothing of it is. `untold`: nothing is counted yet, as nobody
 * was shown the notice. `since` is null while nothing is counted, and another one after somebody turned the counts off:
 * what was used and shown goes with the one it was gathered under, and what a page has from before is not taken.
 *
 * POST /v1/alerts/opened: somebody tapped an alert that was sent under this `since`. One without it is not told.
 */
export const Told = z.object({ opened: z.optional(z.string()), used: z.optional(z.array(z.string()).check(z.maxLength(100))), shown: z.optional(z.array(z.string()).check(z.maxLength(100))), since: z.optional(z.number()), seen: z.optional(z.number()), off: z.optional(z.literal(true)),
  /** The settings of this device that are not as they came, by a key of its own, and by which list of them (counted.ts). */ settings: z.optional(z.object({ list: z.number(), device: z.string().check(z.maxLength(64)), changed: z.record(z.string(), z.nullable(z.string())) })) });
export type Told = z.infer<typeof Told>;
export const Tapped = z.object({ since: z.number() });
export const Counting = z.object({ untold: z.boolean(), since: z.nullable(z.number()) });
export type Counting = z.infer<typeof Counting>;

/**
 * POST /v1/late: a page got no answer from its own browser for `ms` milliseconds, and goes on without it, as with a
 * message that it cannot write down. The PC writes it into its log, since nobody sees the one of a phone. What it waited
 * for: the `store` of the device, to `read` a file, to `draw` a photo smaller, or the `parts` of these screens that send files.
 */
export const Late = z.object({ what: z.enum(["store", "read", "draw", "parts"]), ms: z.int() });
export type Late = z.infer<typeof Late>;
