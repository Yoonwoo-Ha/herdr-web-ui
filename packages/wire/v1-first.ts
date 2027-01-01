/**
 * The part of v1.ts that the client parses for its first picture (the list stream, writing, receipts, layout results,
 * and failures). v1.ts re-exports all of this alongside the rest, so lazy parts load the remaining schemas only when needed.
 */
import * as z from "zod/mini";

/** One of these words, or `other` for one that only a newer version has. */
export const word = <const Word extends string, const Other extends string | undefined>(words: readonly Word[], other: Other) =>
  z.pipe(z.string(), z.transform((said): Word | Other => words.find((one) => one === said) ?? other));
/** The items of a list this version knows; the others belong to a newer one. */
export const known = <Schema extends z.ZodMiniType>(schema: Schema, items: readonly unknown[]): z.infer<Schema>[] =>
  items.flatMap((item) => { const read = schema.safeParse(item); return read.success ? [read.data] : []; });

export const id = z.string();
/** Milliseconds since 1970, by the PC's clock. */
export const time = z.number();

// ── What a PC tells by itself: GET /v1/events, or a WebSocket there ──────────────────────────────────────────────────

/** herdr's five words. `done` is finished and not looked at yet; `blocked` waits for an answer. */
export const Status = word(["working", "blocked", "done", "idle", "unknown"], "unknown");
export type Status = z.infer<typeof Status>;

/**
 * Another PC, which this one passes requests on to: it answers all of /v1 under /pc/:id. `server` is what a PC is by
 * itself, whatever it is called and whoever names it. `way`: how it is reached, `address` where somebody typed its
 * address. `update`: a newer Ovis can be put on it from here, by today's /api/machines/:id/update; that was `offered`, `runs`, or `failed` the last time.
 * `cut`: somebody disconnected it there, by today's /api/machines/:id, where it is renamed and removed too; not one of `way` "hc", which herdr-core has.
 * `why`: why one of `way` "ssh" is not reached, by a name (`SshPcFailure`, ../protocol/machines.ts); `command` ends that where somebody runs it in a terminal of this PC.
 */
export const OtherPc = z.object({ id, name: z.string(), server: z.optional(z.string()), way: z.optional(z.string()), update: z.optional(word(["offered", "runs", "failed"], undefined)), /** With the release that it offers it can be seen here. */ brings: z.optional(z.literal(true)), cut: z.optional(z.literal(true)), why: z.optional(z.string()), command: z.optional(z.string()) });
export type OtherPc = z.infer<typeof OtherPc>;

/** The agents a restart of the PC or of its runtime ended, each while its terminal stands there again with only a shell: `at` is when it last ran. What the runtime brings back by itself is not among them. */
export const Stopped = z.object({ restart: id, panes: z.array(z.object({ pane: id, agent: z.object({ id, name: z.string() }), at: time })) });
export type Stopped = z.infer<typeof Stopped>;

/** What stands first in the list: a workspace, or the agent of a pane, of the PC `pc` where it is not the one that tells it. `id` is the one today's Ovis has for it. */
export const Pin = z.object({ pc: z.optional(id), kind: z.enum(["workspace", "pane"]), id, /** Told of an agent that today's Ovis lets nobody close: with the pin it would lose that too. */ locked: z.optional(z.boolean()) });
export type Pin = z.infer<typeof Pin>;

/** A pane whose program ended by itself: nobody closed it. As it was then; a plain terminal has no `agent`. */
export const Ended = z.object({ id, /** As that of the pane. */ own: z.optional(id), at: time, title: z.string(), agent: z.nullable(z.object({ id, name: z.string() })), quiet: z.optional(z.boolean()), finish: z.optional(word(["held", "told", "long"], undefined)) });
export type Ended = z.infer<typeof Ended>;

/** A `Question.tool`: whether the agent may work in that Chrome. `topic` is the name of its computer, `about` the page that it is to open there. */
export const OWN_CHROME = "my Chrome";
/** Its options. `always`: every agent may from then on, and nobody is asked any more. An older Ovis has no such one. */
export const OWN_ANSWERS = ["yes", "always", "no"] as const;
export type OwnAnswer = typeof OWN_ANSWERS[number];

export const Pc = z.object({
  kind: z.literal("pc"),
  name: z.string(),
  server: z.optional(z.string()),
  /** `herdr`, `herdr-core`, or by its name one that only a newer version knows. */
  runtime: z.string(),
  /** The runtime's version, null until it answered once. */
  version: z.nullable(z.string()),
  /** Another one whenever the runtime was started anew: it gives the ids of its panes out again then. */
  run: z.optional(z.string()),
  /** Why the runtime does not answer now; what it said last stays in the list. */
  problem: z.nullable(z.string()),
  /** Told with `problem`: it is being asked, and has not failed to answer so far. */
  reads: z.optional(z.boolean()),
  /** Told with `problem`: it does not run, and somebody has to start it. */
  off: z.optional(z.boolean()),
  /** The workspaces in the order to show them. */
  workspaces: z.array(id),
  others: z.optional(z.array(OtherPc)),
  /** Whether what is left of the accounts is shown, as somebody said it for all devices; null where each says it for itself. */
  usage: z.optional(z.nullable(z.boolean())),
  stopped: z.optional(Stopped),
  /** It looks itself whether closing something cuts anything off (`Change.resting`), which an older one does not. */
  looks: z.optional(z.literal(true)),
  /** It puts a pane to any side of another one, and into a tab of its own (`put` and `own_tab`, v1.ts), which an older one does not. */
  puts: z.optional(z.literal(true)),
  /** Their own Chromes, none while no such thing is connected; absent where this PC knows of none. What each is `chromesIn` (v1.ts) reads, as no list shows it. */
  chromes: z.optional(z.array(z.unknown())),
  /** It keeps itself which of its agents are locked (`Pane.locked`), which an older one does not. */
  locks: z.optional(z.literal(true)),
  /** What somebody chose there for all their devices, by the names today's settings have. What nobody chose is not among it. */
  settings: z.optional(z.looseObject({})),
  /** The pane that herdr's own window has in front. */
  front: z.optional(id),
  /** To let go of a mark in a terminal copies nothing, as somebody chose for herdr itself there (`copy_on_select`). */
  only_marks: z.optional(z.literal(true)),
  /** What somebody pinned, on whichever device, in the order it stands in: of this PC, and of those behind it. */
  pins: z.optional(z.pipe(z.array(z.unknown()), z.transform((pins) => known(Pin, pins)))),
  /** The runtime's programs end with the last login of the account it runs under. `user`: that account, which has to be let linger for them to stay. */
  logout: z.optional(z.object({ user: z.nullable(z.string()) })),
  /** When its programs ended all at once last: what held them was killed, as Linux does where the memory is used up. */
  lost: z.optional(time),
  /** The panes that ended by themselves within the last minute, the last one last. Where all ended at once only `lost` says so. */
  ended: z.optional(z.pipe(z.array(z.unknown()), z.transform((all) => known(Ended, all)))),
  /** It shows the web pages beside its panes, and lets a person use them and open one (/v1/panes/:pane/browser), which an older one does not. */
  browses: z.optional(z.literal(true)),
  /** Who gives no room for such a page is shown it all the same (BrowserQuery), as a phone that only looks on. */
  glances: z.optional(z.literal(true)),
  /** The web pages that a person has though their pane, which was `pane`, is gone: each is at /v1/panes/:pane/browser by its own `id`. */
  pages: z.optional(z.array(z.object({ id, pane: id }))),
});
export type Pc = z.infer<typeof Pc>;

export const Workspace = z.object({
  kind: z.literal("workspace"),
  id,
  name: z.string(),
  /** Marked role=background by its launcher. No other workspace metadata is sent. */
  background: z.optional(z.literal(true)),
  /** Its panes in the order to show them, and the tabs these stand in. */
  panes: z.array(id),
  tabs: z.array(id),
  /** The one of them that stands in front there, where the runtime keeps one. */
  front: z.optional(id),
  /** The folder it was opened in. */
  folder: z.optional(z.string()),
  /** Not a workspace, but the terminals that are in none: it is not closed as one. */
  loose: z.optional(z.literal(true)),
  /** The git repository of that folder: all workspaces with the same `id` are of one. `linked`: in one of its worktrees, not in its main checkout. `told`: the runtime knows it too, as it does of a workspace that worktrees were made from, and not only from looking at the folder. */
  repo: z.optional(z.object({ id, linked: z.boolean(), told: z.optional(z.literal(true)) })),
  /** What can be done here with the worktrees of that repository: from its main checkout others are made and opened (`starts`), and one that is a worktree itself can be deleted (`deletes`). A folder that is in no repository may have some `inside`, to choose from. */
  worktrees: z.optional(word(["starts", "deletes", "inside"], undefined)),
  /** The folder that is deleted then: the workspace may work further down in it. */
  checkout: z.optional(z.string()),
  /** The branch checked out there; none is told while no branch is. */
  branch: z.optional(z.string()),
  /** HEAD is at a commit of its own there: what is committed is on no branch. */
  detached: z.optional(z.literal(true)),
  /** The branch that the open pull request of its own branch is to go into. */
  base: z.optional(z.string()),
  /** Its branch's pull requests and those its agents spoke of last, the one that most needs somebody first. Of an open one the state tells what it waits for: `failing` checks, `changes` that were asked for, `pending` checks, or nothing. A device that may only look is told of none, nor of `base`. */
  pulls: z.optional(z.array(z.object({ number: z.number(), url: z.string(), title: z.string(), state: word(["failing", "changes", "pending", "open", "draft", "merged", "closed", "other"], "other") }))),
});
export type Workspace = z.infer<typeof Workspace>;

/**
 * How the panes of a tab stand, each as `{ pane: id }` in whatever way a later version may add, or this one would lose it: `second` right of or under `first`, which has `share` of the whole, 0 to 1.
 */
export type Shape = { pane: string } | { split: "right" | "down"; share: number; first: Shape; second: Shape };
export const Shape: z.ZodMiniType<Shape> = z.union([
  z.object({ pane: id }),
  z.object({ split: z.enum(["right", "down"]), share: z.number(), first: z.lazy(() => Shape), second: z.lazy(() => Shape) }),
]);

export const Tab = z.object({
  kind: z.literal("tab"),
  id,
  /** What somebody called it; null while nobody has, or on herdr 1 while it is called the number of its place, which that calls it too. */
  name: z.nullable(z.string()),
  shape: Shape,
  /** The one of its panes that has all of the tab for now. */
  alone: z.nullable(id),
  /** How its panes stand is not Ovis's to change: `split`, `share` and `alone` are refused. */
  fixed: z.optional(z.literal(true)),
});
export type Tab = z.infer<typeof Tab>;

/**
 * The pane, and the agent in it, that is Collie: a helper Ovis has itself, where it is told to (OVIS_COLLIE=1). It has a chat
 * like any other and no terminal, stands in no workspace, and nothing of it waits or is counted among what does there.
 */
export const COLLIE = "collie";
/** Whether that is the pane of a Collie: the first one, or one that a person has made beside it. */
export const isCollie = (id: string): boolean => id === COLLIE || /^collie-[0-9a-f]{8}$/.test(id);
/** What Collie does without asking the person: nothing but reading; `small` things too, which only look, or note what it is to remember; or `all`, but where keys and passwords lie. */
export const Allows = z.enum(["ask", "small", "all"]);
export type Allows = z.infer<typeof Allows>;

export const Pane = z.object({
  kind: z.literal("pane"),
  id,
  /** herdr's own id of it, by which today's Ovis knows it, where that is another one: it went to another workspace. */
  own: z.optional(id),
  /** The id its runtime has for the terminal in it, which stays the same wherever the pane goes: by that a tab is pinned, here and in today's Ovis. */
  term: z.optional(id),
  /** The agent that runs in it; null for a plain terminal. */
  agent: z.nullable(z.object({ id, name: z.string() })),
  status: Status,
  /** Told with `working`: its turn has ended, and what it started in the background goes on, which wakes it when it ends. It has not finished before that. */
  background: z.optional(z.boolean()),
  /** Jobs left running independently of the turn at the prompt. */
  backgroundCount: z.optional(z.number()),
  /** A watch woke it after the last finished turn, with no further message from the person. Also of a turn that an error ended. */
  continued: z.optional(z.literal(true)),
  /** A completion that predates the first reading, even if its record arrived later. */
  previous: z.optional(z.literal(true)),
  /** What somebody called it or its tab, else what its agent calls the conversation, else its folder's name. */
  title: z.string(),
  /** Somebody gave the pane itself its title, which a change `name` to "" takes away again. */
  named: z.optional(z.literal(true)),
  /** What its agent calls the conversation, where that is not the title. */
  topic: z.optional(z.string()),
  folder: z.string(),
  /** Another one whenever its chat has something new: read on from there. Told for the panes whose chat was read last. */
  chat: z.optional(z.string()),
  /** When its status became what it is, where that is known. */
  since: z.optional(time),
  /** So many questions it asks in words of its own while it is `working`, and goes on without, also once its turn is over: somebody may want to look. A message answers them. */
  asks: z.optional(z.number()),
  /** The last words of an agent at rest, one line. */
  said: z.optional(z.string()),
  /** Its last turn ended with an error, which `said` tells: it is not finished, and goes on only when somebody writes. */
  failed: z.optional(z.boolean()),
  /** The next message the program proposes by itself. */
  suggestion: z.optional(z.string()),
  /** The person wants no alerts of it, on any device. */
  quiet: z.optional(z.boolean()),
  /** Somebody locked its agent: this PC ends it for no device. */
  locked: z.optional(z.literal(true)),
  /**
   * Whose its finish is, where another agent has part in it. `held`: that one gave it the work and has its report, and is
   * to finish later. `told`: it has finished too, so nobody need hear of this one. `long`: this one finishes for those it
   * gave work to, as after a long turn however short it was.
   */
  finish: z.optional(word(["held", "told", "long"], undefined)),
  /** The pane that started this one, or whose agent had it opened for a task, where that is known and still there. */
  parent: z.optional(id),
  /** How many tokens the conversation of its agent takes of the `window` there is for it, in steps of one percent of that, where both are known. */
  context: z.optional(z.object({ used: z.number(), window: z.number() })),
  /** How many of the steps of its agent's plan are done, and what it says of the one it is at. */
  plan: z.optional(z.object({ done: z.number(), total: z.number(), current: z.optional(z.string()) })),
  /** What plugins of herdr attached to it, each a few words such as "5h 95%", as far as herdr's own list shows them and in that order. */
  notes: z.optional(z.array(z.string())),
  /** The page that its agent opened last and that is still open, and when it did that. `driven`: one that it presses and types in now, since then, in a browser of its own, as /v1/panes/:pane/browser shows it, and today's Ovis beside the pane with this id there. */
  page: z.optional(z.object({ url: z.string(), at: time, driven: z.optional(id), /** In the person's own Chrome, on the computer of that name; another `browser` than Chrome by its name. */ chrome: z.optional(z.string()), browser: z.optional(z.string()) })),
  /** Its agent handed a page beside it to a person at a computer, for this `reason` in words of its own, and hears nothing of that page until it has it back: the pane is `blocked` for so long, whether its turn goes on or has ended, and `since` then, unless its screen asks something too. */
  handed: z.optional(z.object({ at: time, reason: z.string() })),
  /** herdr 1: nothing is above what its agent shows. The wheel goes to the agent then, and does not move old lines of herdr's. */
  whole: z.optional(z.boolean()),
  /** herdr 1 could not bring it back when it was started anew, and says so why: there is no terminal in it, and nobody can type there. */
  unrestored: z.optional(z.string()),
  /** Told of Collie alone. One that only a later version knows is as if it were not told. */
  allows: z.optional(z.object({ now: word(["ask", "small", "all"], "other"), /** So often it was chosen. */ turn: z.number() })),
  /** Told of a Collie by an Ovis that has several: what somebody called it, what it is for and which face they gave it, each where they have. `unread`: there are others, which cannot be read now, so none can be made, changed or put away. */
  collie: z.optional(z.object({ name: z.optional(z.string()), about: z.optional(z.string()), face: z.optional(z.string()), /** Which agent it is. */ agent: z.optional(z.string()), unread: z.optional(z.literal(true)), /** One of the others could not be begun. */ lost: z.optional(z.literal(true)) })),
  /** The work that Collie handed on in this conversation and that is not done, the last first. `pane`: where its agent is, null while that is being opened. */
  hands: z.optional(z.array(z.object({ id, name: z.string(), agent: id, pane: z.nullable(id) }))),
  /** Collie's conversations before this one, the last first. `title`: the first words said there, null where nobody knows them. `at`: when it was left. */
  earlier: z.optional(z.array(z.object({ conversation: z.string(), title: z.nullable(z.string()), at: z.number() }))),
});
export type Pane = z.infer<typeof Pane>;

/**
 * A question an agent asks on its screen. `id` is this one time it was asked, not its words: the same dialog shown
 * again is another question with another id, so an old card can never answer a new dialog.
 *
 * Whoever reads drops a field it does not know. So a question that must not be answered without one is told as a dialog that
 * cannot be read, and with that field.
 *
 * A sign that nobody would see, or that turns words around, stands in its words by its number: `⟨U+202E⟩`.
 */
export const Question = z.object({
  kind: z.literal("question"),
  id,
  pane: id,
  asked: time,
  text: z.string(),
  /** The whole command, file or plan it is about, never shortened. */
  about: z.nullable(z.string()),
  /** The part of `about` that is the command itself, where that says more: what for, or why it asks. */
  command: z.optional(z.string()),
  /** It asks whether to go on with the plan that `about` is, in Markdown. */
  plan: z.optional(z.literal(true)),
  /** What it is about in a word or two, as the agent calls it: a heading for `text`. */
  topic: z.optional(z.string()),
  /** Which browser of their own that is, where it is not Chrome. */
  browser: z.optional(z.string()),
  /** Which one it is of several that are asked together, such as `1/2`. */
  place: z.optional(z.string()),
  /** Which words of it are Ovis's and none of its agent, in English (ours.ts): whoever draws it has its own for them. */
  ours: z.optional(z.array(z.string())),
  /** It comes behind the last of those: its one option sends the answers, which `about` tells, also where some have none. */
  sends: z.optional(z.literal(true)),
  /** It is out of sight, as somebody has scrolled up in the terminal, and its one option brings it back there. The words are Ovis's: whoever draws it has its own for them. */
  away: z.optional(z.literal(true)),
  /** Empty together with `write: false`: this dialog cannot be read, and is answered key by key where `screen` is told, else in the terminal. One whose `detail` comes only while the terminal's pointer is on it has another `id` then: that is given by whoever has read it. `away`: a part of that is out of sight, so it is given in the terminal alone. */
  options: z.array(z.object({ id, label: z.string(), detail: z.nullable(z.string()), away: z.optional(z.literal(true)) })),
  /** More than one option may be chosen. */
  many: z.boolean(),
  /** An answer in one's own words is possible. */
  write: z.boolean(),
  /** One may go on without an answer: with neither an option nor words. Where a PC does not say so, one may not. */
  optional: z.optional(z.literal(true)),
  /** Its answer is kept by Ovis, and goes to its program together with the one to the last of them. */
  kept: z.optional(z.literal(true)),
  /** The agent asks it in words of its own, its `text` is Markdown, and no answer allows it anything. `about` is then a word on it, as which of how many it is. */
  prose: z.optional(z.literal(true)),
  /** It asks whether the agent may use this tool of its own, by its name there. The words are Ovis's, and so are the two answers, `yes` and `no`: whoever draws it has its own for them. */
  tool: z.optional(z.string()),
  /** A yes is for one turn of the agent alone: nobody can tell in which conversation it is, and it asks anew. */
  anew: z.optional(z.literal(true)),
  /** Its program waits no longer than this, and then denies it by itself. */
  ends: z.optional(time),
  /** The key that leads back to the question before this one, where there is one now. */
  back: z.optional(z.string()),
  /** What it is answered with already, as its program shows that: somebody has come back to it. `text` is only there while nobody can be writing it in the terminal. */
  given: z.optional(z.object({ options: z.array(id), text: z.nullable(z.string()) })),
  /** What the terminal shows of a dialog that cannot be read. `id` is another one whenever that is, but for a time that runs on: the question stays the same one while somebody moves in it. */
  screen: z.optional(z.object({ id, text: z.string() })),
});
export type Question = z.infer<typeof Question>;

/**
 * What is used of one account's allowance, as its program says it. An account that a hub or another PC has too is known
 * by the same id everywhere. GET /v1/limits has them read again now, and answers when that is done. The list does not wait
 * for that: it tells of each as soon as it is read.
 */
export const Limit = z.object({
  kind: z.literal("limit"),
  id,
  agent: id,
  /** Its address, or another name to know it by. */
  account: z.string(),
  plan: z.nullable(z.string()),
  /** Where it stands in the order somebody put the accounts in, from 0. */
  place: z.optional(z.number()),
  /** When the numbers were read; null before the first time. */
  read: z.nullable(time),
  /** `used` from 0 to 1. `of`: what it is about alone, a model say; null for all. Past `resets` it is used no more. `read`: when it was read, where that was before the others. */
  windows: z.array(z.object({ span: word(["session", "day", "week", "month", "other"], "other"), of: z.nullable(z.string()), used: z.number(), resets: z.nullable(time), read: z.optional(time) })),
  /** What may be used beyond that: money (`currency`) or the program's own credits, spent and at most, or what is left of them. */
  extra: z.nullable(z.object({ currency: z.nullable(z.string()), used: z.nullable(z.number()), most: z.nullable(z.number()), left: z.nullable(z.number()), unlimited: z.optional(z.boolean()) })),
  /** How many times it may be started anew before its time (0: none is left; absent: nobody says), and when the first of these ends. */
  spare: z.optional(z.object({ count: z.number(), ends: z.nullable(time) })),
  /**
   * Why the numbers are not read now. `signed_out`: somebody has to sign in with the program itself; `locked`: this PC does
   * not open its keychain; `slow_down`: the maker wants to be asked less; `down`: it has trouble itself; `offline`: this PC
   * does not reach it; `unreadable`: what it says is not understood; `resting`: the hub set it aside while its limit is used
   * up; `hub_signed_out`: sign in again in the hub; `hub_refused`: the hub refused the key; `hub_down`: the hub was not
   * reached; `hub`: the hub does not tell.
   */
  problem: z.nullable(word(["signed_out", "locked", "slow_down", "down", "timeout", "offline", "unreadable", "resting", "hub_signed_out", "hub_refused", "hub_down", "hub", "failed"], "failed")),
  /** Until when it rests or is not asked again, where that is known. */
  until: z.optional(time),
  /** By this name the program on this PC can be signed in to it again. */
  renew: z.optional(z.string()),
});
export type Limit = z.infer<typeof Limit>;

export const Entity = z.discriminatedUnion("kind", [Pc, Workspace, Tab, Pane, Question, Limit]);
export type Entity = z.infer<typeof Entity>;

/** Every pane that is named somewhere in it. */
const panesOf = (shape: unknown): string[] => typeof shape !== "object" || shape === null ? [] : Object.entries(shape).flatMap(([name, value]) => name === "pane" && typeof value === "string" ? [value] : panesOf(value));
const sideBySide = ([first, ...others]: readonly string[]): Shape => others.length === 0 ? { pane: first! } : { split: "right", share: 1 / (others.length + 1), first: { pane: first! }, second: sideBySide(others) };
/**
 * What the list of a PC has in it. A kind of thing this version does not know is left out. A tab whose panes stand in a way
 * it does not know has them side by side, and is not changed from here; and a question that is made otherwise is one that
 * cannot be read: nobody answers it but in the terminal.
 */
export const entitiesIn = (items: readonly unknown[]): Entity[] => items.flatMap((item) => {
  const read = Entity.safeParse(item);
  if (read.success) return [read.data];
  const tab = z.object({ kind: z.literal("tab"), id, name: z.catch(z.nullable(z.string()), null), shape: z.unknown() }).safeParse(item).data, panes = panesOf(tab?.shape);
  if (tab && panes.length > 0) return [{ ...tab, shape: sideBySide([...new Set(panes)]), alone: null, fixed: true as const }];
  const asked = z.object({ kind: z.literal("question"), id, pane: id, asked: z.catch(time, 0), text: z.catch(z.string(), "") }).safeParse(item).data;
  return asked ? [{ ...asked, about: null, options: [], many: false, write: false }] : [];
});

/** What an entity is kept and removed by. A PC tells only of itself, so it has no id of its own here. */
export const keyOf = (entity: Entity): string => entity.kind === "pc" ? "pc" : `${entity.kind}:${entity.id}`;

/**
 * One event. `all` comes first on every connection, and again to a reader too slow for the changes; it replaces
 * everything known, so there is nothing to catch up on. A `change` carries whole entities, never parts, and the keys
 * of those that are gone. `watch`: the device that reads may only look, and whatever would type or change something is refused.
 *
 * With `?others` the stream also tells of each PC of `Pc.others`, for a browser opens only six to one address: `pc` says of
 * which, and is not there for the PC that is asked. One is `away` that says nothing: it is `off` or out of reach; its Ovis
 * is older than this and has to be `update`d; or it `refused` the PC that asks for it. An `all` says that it is back.
 */
export const pc = z.optional(id);
export const Event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("all"), pc, entities: z.array(z.unknown()), watch: z.optional(z.literal(true)) }),
  z.object({ type: z.literal("change"), pc, put: z.array(z.unknown()), gone: z.array(z.string()) }),
  z.object({ type: z.literal("away"), pc: id, why: word(["off", "update", "refused"], "off") }),
]);
export type Event = { type: "all"; pc?: string; entities: Entity[]; watch?: true } | { type: "change"; pc?: string; put: Entity[]; gone: string[] } | { type: "away"; pc: string; why: "off" | "update" | "refused" };

/** So many chats at once tell what is written in them. */
export const MOST_LOOKS = 12;

/**
 * One more event: what the agent of a pane writes now, before its record has it. The first `keep` characters of what was
 * told of this pane before stay, and `text` follows them; nothing at all is nothing that is being written. The first one
 * comes at once. So it is on GET /v1/panes/:pane/writing, which tells of this pane alone and is for the PC that passes it on.
 */
export const Writing = z.object({
  type: z.literal("writing"), pc, pane: id,
  /** The chat's `conversation` it belongs to, and the newest entry there when this was told: once there is a text after that, these words are in it. No conversation: it is not known yet, or not any more, what it writes. */
  conversation: z.nullable(id), after: z.nullable(id),
  keep: z.number(), text: z.string(),
  /** It makes its conversation shorter now, and does nothing else meanwhile. */
  compacts: z.optional(z.boolean()),
});
export type Writing = z.infer<typeof Writing>;

/**
 * `request` is made once per tap and sent again after a lost connection: the PC remembers what became of it and never
 * types twice for one. A client that could not hand an answer over for 15 minutes drops it; a message it keeps.
 */
export const request = z.uuid();

/** Where a message went: into this conversation, after this entry, or before there was any. */
const Place = z.object({ conversation: id, after: z.nullable(id) });

/**
 * What became of an answer, a message or a change of the model, only as far as the PC could see it on the screen:
 *   delivered  the program took it. `back`, of a stop: the messages that the agent then put back into its line, unread, each
 *              with its files as lines. `opened`, of a command: a view of the program's own has come in place of
 *              that line, which only the terminal shows. `place`, of a message whose `conversation` was null: the one
 *              that it went into, where that is certain, and the newest entry there before it
 *   gone       the question is not on the screen any more; `now` is the one that is, if any. Nothing was typed
 *   refused    nothing of it was typed, and why: a question waits; somebody's own words stand in the line for messages; that
 *              line is not on the screen, as another view is open in the terminal; no agent runs there; the pane has gone
 *              on with another conversation; the agent works, and takes a change only at rest; Collie's program is not
 *              on this PC, nobody is signed in with it, or a file that it reads at its start is a link; it begins with
 *              "!", and nobody knows that this agent would not run it as a command. `draft` are those words,
 *              where a message can take their place
 *   unclear    it was typed and nothing shows that it was taken: look at the terminal. `place` as above.
 *              `noEnter`: the PC stopped before the submit key. Restore the draft without retrying it.
 */
export const Receipt = z.discriminatedUnion("result", [
  z.object({ request, result: z.literal("delivered"), back: z.optional(z.array(z.object({ request, text: z.string() }))), opened: z.optional(z.literal(true)), place: z.optional(Place) }),
  z.object({ request, result: z.literal("gone"), now: z.catch(z.nullable(Question), null) }),
  z.object({ request, result: z.literal("refused"), why: word(["question", "draft", "no_input", "no_agent", "conversation", "working", "not_installed", "signed_out", "linked", "too_old", "other_rules", "other_tools", "lacks", "command", "failed"], "failed"), draft: z.optional(z.string()) }),
  z.object({ request, result: z.literal("unclear"), place: z.optional(Place), noEnter: z.optional(z.literal(true)) }),
]);
export type Receipt = z.infer<typeof Receipt>;

/** What it answers: the pane it made. When it was not done, a `Failure` says why; with a status from 500 on, that nobody knows whether it was. */
export const Changed = z.object({ pane: z.nullable(id) });
export type Changed = z.infer<typeof Changed>;

/** Every refusal of a request, with an HTTP status that fits. `message` is for a person, in English. `pane`: a change made that one all the same, but could start nothing in it. */
export const Failure = z.object({ error: z.object({ code: z.string(), message: z.string(), files: z.optional(z.array(z.string())), more: z.optional(z.boolean()), pane: z.optional(id) }) });
export type Failure = z.infer<typeof Failure>;
