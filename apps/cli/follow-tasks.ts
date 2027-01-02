/**
 * `ovis sdk follow TASK_ID...`: the one way an agent waits for the tasks it handed out. It returns when a task reports,
 * ends, or shows a prompt it has not named yet, and says in one short text per task what happened and what to do next.
 * It waits for a page that the person has too, by its panel's ID: until it is the agent's again, or it is closed.
 *
 * It keeps nothing. Every round reads the tasks as they are now, so a run that was cut off is only run again: what
 * happened between is still there to be told. What a run told is a mark on that ID in the command it prints for the next
 * run, so a prompt that is still open, or a restart of Ovis, is told once and then waited past. An ID without its mark is
 * told again, never missed.
 */
import { createHash } from "node:crypto";
import type { ControlState } from "../../packages/protocol/browser-control.ts";
import { LOCAL_MACHINE } from "../../packages/protocol/machines.ts";
import { taskNeedsAttention, TASK_WAIT_MS, type NativeTask } from "../../packages/protocol/native-task.ts";
import type { InteractivePrompt } from "../../packages/protocol/pane-prompt.ts";
import { OvisError, toOvisError, type OvisClient } from "../../packages/sdk/index.ts";

/**
 * What an earlier run told of a task: a prompt (by the task's change and the card), Ovis's restart, or an end without a
 * report. After a restart the task changes no more, so a prompt is named by its pane's change (`paneChange`) and the card;
 * `at` is null while none was told.
 */
export type Told =
  | { readonly kind: "prompt"; readonly at: number; readonly card: string | null }
  | { readonly kind: "restart"; readonly at: number | null; readonly card: string | null }
  | { readonly kind: "end" };
export interface Followed { readonly id: string; readonly told: Told | null }

export interface FollowOptions {
  readonly tasks: readonly Followed[];
  /** A client of the host as it is now. Asked again after Ovis went away: it may come back on another port. */
  readonly connect: () => Promise<OvisClient>;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Ends the wait with nothing new after this long. Absent: no limit. */
  readonly timeoutMs?: number | undefined;
  /** the connection flags of this run are not repeated in the next command: one can hold a secret */
  readonly flags?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly now?: () => number;
  readonly pause?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** The gap between two looks at what no request waits for: a prompt told already, a worker followed by its pane. */
export const FOLLOW_LOOK_MS = 5_000;
/** Requests that wait on the host at once. It has 64 places for every reader of this PC. */
export const FOLLOW_WAITS = 16;
/** How long Ovis may not answer, as while it restarts. */
export const FOLLOW_DOWN_MS = 120_000;
/** How long one request may take: past it the host counts as one that does not answer. */
const ANSWER_MS = 30_000;
/** After a wake, what comes with it is told in one go: two workers that end together, a report and its turn's end. */
const SETTLE_MS = 250;
/** How long something has to stay so before it is told: a card not drawn yet, a rest between two steps, an agent being restarted. */
const CARD_MS = 5_000;
const REST_MS = 10_000;
const GONE_MS = 30_000;
const SUMMARY_CHARS = 700;

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const FOLLOWED = new RegExp(`^(${UUID})(?::([pr])([0-9a-z]{1,12})(?:-([0-9a-f]{8}))?|:([re]))?$`, "i");
/** The ID of a page's panel. */
const isPage = (id: string): boolean => /^bp_[\w-]{5,61}$/.test(id);

/** `TASK_ID` or `TASK_ID:mark`, as the last run printed it, or a page's `PANEL_ID`. */
export function parseFollowed(text: string): Followed {
  if (isPage(text)) return { id: text, told: null };
  const match = FOLLOWED.exec(text);
  if (!match) {
    throw new OvisError({ kind: "usage", code: "invalid_arguments", message: `"${text}" is the ID of no task and no page.`,
      hint: "Pass the id of each task (tasks.start and tasks.assign return it, tasks.list has them all) and the panelId of each page, or the command the last run printed." });
  }
  const [, id, kind, at, card, bare] = match;
  return { id: id!.toLowerCase(), told: kind ? { kind: kind.toLowerCase() === "p" ? "prompt" : "restart", at: parseInt(at!, 36), card: card ?? null }
    : bare ? bare.toLowerCase() === "r" ? { kind: "restart", at: null, card: null } : { kind: "end" } : null };
}

function marked({ id, told }: Followed): string {
  if (!told) return id;
  if (told.kind === "end") return `${id}:e`;
  return `${id}:${told.kind === "prompt" ? "p" : "r"}${told.at?.toString(36) ?? ""}${told.card ? `-${told.card}` : ""}`;
}

/** What a round found of one task. `news` with no `told`: nothing more can come of it, and it leaves the next command. */
type Seen =
  | { readonly kind: "runs"; readonly told: Told | null; readonly held: boolean; readonly where: string; /** of a page, the state that was read */ readonly seq?: number }
  | { readonly kind: "news"; readonly text: string; readonly told: Told | null }
  | { readonly kind: "over"; readonly told: Told };

/** Another agent's or a page's words, shown as such: one block, without control characters, cut where it is long. */
function quoted(text: string, limit = SUMMARY_CHARS): string {
  const plain = text.replace(/\r\n?/g, "\n").replace(/[^\n\P{Cc}]|[\u2028\u2029]/gu, " ").trim();
  const cut = plain.length > limit ? `${plain.slice(0, limit)}…` : plain;
  return cut.split("\n").map((line) => `  | ${line}`).join("\n");
}

const call = (tool: string, input: Record<string, string>) => `ovis sdk call ${tool} --input '${JSON.stringify(input)}'`;
const nameOf = (task: NativeTask) => `Task ${task.id} (${task.agent}${task.to ? ` in ${task.to}` : ""})`;
const conversation = (task: NativeTask) => task.to ? call("sessions.read", { paneId: task.to }) : "ovis sdk call sessions.list";
const RECOVERY = "`ovis sdk guide recovery`";

/** Why this Ovis hands no task to Codex. A second try ends the same way. */
const NO_CODEX: Readonly<Record<string, string>> = {
  codex_target_off: "Codex takes no task from this Ovis as it is set up. Its host would need OVIS_CODEX_SHELL=1, which is the person's choice",
  codex_herdr_unsupported: "Codex takes no task from Ovis on Herdr, also not after a first message in its tab",
  codex_version_unsupported: "Ovis cannot hand a task to the version of Codex that is installed",
  platform_unsupported: "Ovis cannot hand a task to this agent on Windows",
};

/** What an ended task without a report says, and the next step. A reason this command does not know is told as it is. */
function endOf(task: NativeTask): string {
  const { state, reason } = task;
  switch (reason) {
    case undefined: break;
    case "task_report_missing":
      return `ended its turn without a report, which is no result.\nNext: read what it did and said: ${conversation(task)}`;
    case "task_worker_gone":
      return `died: its process ended in its open tab, and nobody started it again.\nNext: read what it left in its folder and its conversation, then give the rest to a new worker (${RECOVERY}).`;
    case "task_turn_unknown":
      return `was lost sight of: its agent ended, its tab closed, or its time ran out. It may have worked.\nNext: do not send it again. See what it left first (${RECOVERY}).`;
    case "task_delivery_unknown":
      return `may never have got its prompt: Ovis cannot tell.\nNext: do not send it again. Read its conversation first (${RECOVERY}).`;
  }
  const why = reason ? ` (${reason})` : "";
  const never = reason && NO_CODEX[reason];
  if (never) {
    return `was not sent${why}: ${task.to ? "nothing was typed" : "no tab was opened"}. ${never}.\nNext: give the work to another agent, such as claude, with a new key, and tell the person why.`;
  }
  if (state === "needs_terminal") {
    return `was not sent${why}: nothing was typed.\nNext: ${task.to ? `see what its tab asks (${call("sessions.prompt", { paneId: task.to })}), then use tasks.assign` : "start it again"} with a new key.`;
  }
  // its send was refused, and the tab is still there: a second tab would only be refused as well, or leave this one behind
  if (state === "failed" && reason && task.delegationId && task.to) {
    const again = `use tasks.assign to that same tab with a new key, not tasks.start`;
    if (reason === "agent_blocked") {
      return `was not sent${why}: nothing was typed. Its tab shows a question.\nNext: \`ovis sdk guide orchestration\` says who answers it. After that, ${again}.`;
    }
    if (reason === "pending_target_changed") {
      return `was not sent${why}: nothing was typed. At that moment Ovis could not prove which conversation its tab shows.\nNext: read the row of ${task.to} (ovis sdk call sessions.list). Where it is the worker you meant, at rest and with a target, ${again}.`;
    }
    return `was not sent${why}: nothing was typed.\nNext: see what its tab shows (${call("sessions.prompt", { paneId: task.to })}), then ${again}.`;
  }
  if (state === "failed") return `failed${why}.\nNext: look at its tab, then start it once more with a new key.`;
  if (state === "cancelled") return "was cancelled before anything was sent.";
  if (state === "released") return "was cancelled after it was sent.\nNext: its worker can still run. Check before you take over its files.";
  return `ended ${state}${why}, without a report.\nNext: read its conversation, and do not send it again: ${conversation(task)}`;
}

function reportOf(task: NativeTask): string {
  const { outcome, summary, artifacts } = task.report!;
  const files = artifacts.length > 0 ? `\nIt names: ${artifacts.map((path) => JSON.stringify(path)).join(", ")}` : "";
  const rest = summary.trim().length > SUMMARY_CHARS ? ` The whole text: ${call("tasks.read", { id: task.id })}` : "";
  return `reported "${outcome}":\n${quoted(summary)}${files}\nNext: this is a claim. Check it against the work.${rest}`;
}

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 8);

function cardOf(card: InteractivePrompt): string {
  const body = card.body?.trim() ?? "";
  const words = [card.question || card.title, body.length > 300 ? `${body.slice(0, 300)}…` : body, ...card.options.map((option, at) => `${at + 1}. ${option.label}`)];
  return quoted(words.filter((line) => line.trim()).join("\n"));
}

const running = new Set<string>(["opening", "sent", "accepted", "working"]);

class Follow {
  private client: OvisClient | undefined;
  /** since when the host does not answer */
  private down: number | undefined;
  private followed: Followed[];
  /** since when a task has read the same, for what is told only once it stays so */
  private readonly since = new Map<string, { readonly what: string; readonly at: number }>();
  private readonly signal: AbortSignal;
  private readonly now: () => number;
  private readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly until: number;

  constructor(private readonly options: FollowOptions) {
    // the last word on an ID counts, as in a command put together from two runs
    this.followed = [...new Map(options.tasks.map((task) => [task.id, task])).values()];
    this.signal = options.signal ?? new AbortController().signal;
    this.now = options.now ?? Date.now;
    this.pause = options.pause ?? pause;
    this.until = options.timeoutMs === undefined ? Infinity : this.now() + options.timeoutMs;
  }

  async run(): Promise<number> {
    const pages = this.followed.filter(({ id }) => isPage(id)).length;
    const what = [[this.followed.length - pages, "task"], [pages, "page"]].flatMap(([many, name]) => many ? [`${many} ${name}${many === 1 ? "" : "s"}`] : []);
    this.options.stderr(`Following ${what.join(" and ")}. If this is cut off, run the same command again: nothing is missed.\n`);
    try {
      for (;;) {
        if (this.signal.aborted) throw new OvisError({ kind: "timeout", code: "aborted", message: "The wait was stopped." });
        try {
          this.client ??= await this.options.connect();
          if (await this.round(this.client)) return 0;
        } catch (error) {
          if (this.signal.aborted || !away(error)) throw error;
          // Ovis is restarting, or its app was opened again on another port: its host is looked up anew
          await this.leave();
          this.down ??= this.now();
          if (this.now() >= Math.min(this.down + FOLLOW_DOWN_MS, this.until)) {
            this.options.stdout(`Ovis gives no answer. Your workers may still run in its tabs.\nNext: \`ovis status\` says whether it runs. Once it does, ${this.again(this.followed)}\n`);
            throw error;
          }
          await this.pause(Math.min(1_000, this.until - this.now()), this.signal);
        }
      }
    } finally { await this.leave(); }
  }

  private async leave(): Promise<void> {
    const { client } = this;
    this.client = undefined;
    await client?.close().catch(() => {});
  }

  /**
   * One read of the host, cancelled once ANSWER_MS or this run's own time is over: an SDK request has no limit itself. The
   * last look comes when that time is over, and has a second all the same.
   */
  private async read<T>(ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const late = new AbortController();
    const done = new AbortController();
    void this.pause(Math.min(ANSWER_MS, Math.max(1_000, this.until - this.now())), AbortSignal.any([this.signal, done.signal])).then(() => { late.abort(); });
    try { return await ask(AbortSignal.any([this.signal, late.signal])); } finally { done.abort(); }
  }

  /** Reads every task as it is now. True once something was told; otherwise it waits for a change, or the next look. */
  private async round(client: OvisClient): Promise<boolean> {
    const tasks = new Map(this.followed.every(({ id }) => isPage(id)) ? [] : (await this.read((signal) => client.tasks.list({ signal }))).map((task) => [task.id, task]));
    const seen: { readonly id: string; readonly seen: Seen }[] = [];
    // the panes of the workers whose turn Ovis lost in its restart: read once for all of them
    const roster = this.followed.some(({ id, told }) => told?.kind === "restart" && lostInRestart(tasks.get(id)))
      ? await this.read((signal) => client.sessions.list({ signal })) : [];
    for (const { id, told } of this.followed) seen.push({ id, seen: isPage(id) ? await this.page(client, id) : await this.look(client, tasks.get(id), id, told, roster) });
    this.down = undefined;
    // what each reads now goes on from here: a prompt that was answered is forgotten
    this.followed = seen.map(({ id, seen: { told } }) => ({ id, told }));
    const news = seen.filter((each) => each.seen.kind === "news");
    const left = seen.filter((each) => each.seen.kind === "runs" || (each.seen.kind === "news" && each.seen.told !== null && each.seen.told.kind !== "end"));
    const late = this.now() >= this.until;
    if (news.length === 0 && left.length > 0 && !late) {
      await this.change(client, seen);
      return false;
    }
    const parts = news.map((each) => (each.seen as Extract<Seen, { kind: "news" }>).text);
    const still = seen.flatMap((each) => each.seen.kind === "runs" ? [`${each.id} ${each.seen.where}`] : []);
    if (news.length === 0 && left.length > 0) parts.push(`Nothing new in ${Math.round(this.options.timeoutMs! / 1000)} seconds.`);
    if (still.length > 0) parts.push(`Still running:\n${still.map((line) => `  ${line}`).join("\n")}`);
    parts.push(left.length > 0
      ? `Then ${this.again(this.followed.filter((_, at) => !(seen[at]!.seen.kind === "news" && seen[at]!.seen.told === null)))}`
      : "None of them is left to wait for.");
    this.options.stdout(`${parts.join("\n\n")}\n`);
    return true;
  }

  private again(tasks: readonly Followed[]): string {
    return `wait again with${this.options.flags ? " this and the flags of this run" : ""}:\novis sdk follow ${tasks.map(marked).join(" ")}`;
  }

  /** A page that the person has, until it is this agent's again or there is none. Nothing of it is a mark: what it is stays so, and is told again. */
  private async page(client: OvisClient, id: string): Promise<Seen> {
    const over = (text: string): Seen => ({ kind: "news", told: null, text: `Page ${id} ${text}` });
    let state: ControlState;
    try {
      state = await this.read((signal) => client.browser.controlState(id, { signal }));
    } catch (error) {
      if (toOvisError(error).code !== "browser_panel_closed") throw error;
      return over("was closed, and your control of it is over.\nNext: open no other one for the same thing. Ask the person what they want, if you cannot tell.");
    }
    const { control, seq } = state;
    if (!control) return over(`is under nobody's control any more: Ovis was restarted, or its browser ended.\nNext: start a new control (browser.control) if the task still needs the page. It opens anew, and what was typed there is gone.`);
    if (control.holder === "person") return { kind: "runs", told: null, held: true, seq, where: "(the person has it)" };
    return over("is yours again.\nNext: read it (browser.read) before you act: the person has used it meanwhile. If your control is over (browser_control_ended), start one again: it goes on in that page.");
  }

  private async look(client: OvisClient, task: NativeTask | undefined, id: string, told: Told | null, roster: Awaited<ReturnType<OvisClient["sessions"]["list"]>>): Promise<Seen> {
    if (!task) {
      return { kind: "news", told: null, text: `Task ${id} has no record on this Ovis.\nNext: check the ID and the PC with \`ovis sdk call tasks.list\`. A record goes 24 hours after its last change.` };
    }
    const where = `(${task.agent}${task.to ? ` in ${task.to}` : ""})`;
    if (task.report) return { kind: "news", told: null, text: `${nameOf(task)} ${reportOf(task)}` };
    if (task.waiting) return this.asks(client, task, told, where);
    if (!taskNeedsAttention(task)) return { kind: "runs", told: null, held: true, where };
    if (told?.kind === "end") return { kind: "over", told };
    if (lostInRestart(task)) return this.restarted(client, task, told, roster, where);
    // a worker whose turn ended can still report, but nothing says that it will: only a run that waits for others tells it
    const mayReport = task.state === "done" || task.state === "unknown";
    return { kind: "news", told: mayReport ? { kind: "end" } : null, text: `${nameOf(task)} ${endOf(task)}` };
  }

  /** A task that waits for its worker's person. Told once for each asking: the task's change and the card name it. */
  private async asks(client: OvisClient, task: NativeTask, told: Told | null, where: string): Promise<Seen> {
    const before = told?.kind === "prompt" && told.at === task.updatedAt ? told : null;
    const asked = task.to ? await this.read((signal) => askedIn(client, task.to!, signal)) : null;
    const key = asked?.key ?? null;
    if (before && (key === null || key === before.card)) return { kind: "runs", told: before, held: false, where: `${where}, still asks` };
    // a card is drawn a moment after its pane says that it asks
    if (!asked && !before && task.state !== "opening" && !this.stays(task.id, `card:${task.updatedAt}`, CARD_MS)) return { kind: "runs", told, held: false, where };
    const unsent = task.state === "opening" ? `is not sent yet: its new tab asks its person something first (${task.reason ?? "no reason given"}).` : undefined;
    return { kind: "news", told: { kind: "prompt", at: task.updatedAt, card: key },
      text: `${nameOf(task)} ${askingOf(asked, unsent)}${unsent ? " The task is sent by itself after that: do not start it again." : ""}` };
  }

  /**
   * Ovis restarted, and with it went its sight of the turn: the task reads unknown until its report comes. Told once. The
   * next run follows the worker by its pane instead: a report, a prompt, a rest, or its agent gone.
   */
  private async restarted(client: OvisClient, task: NativeTask, told: Told | null, roster: Awaited<ReturnType<OvisClient["sessions"]["list"]>>, where: string): Promise<Seen> {
    if (!task.delegationId) {
      return { kind: "news", told: null,
        text: `Ovis restarted before it sent ${nameOf(task)}.\nNext: ${task.to ? `look at that tab (${call("sessions.read", { paneId: task.to })})` : "look for a new tab of it (`ovis sdk call sessions.list`)"} before you start it again with a new key.` };
    }
    if (told?.kind !== "restart") {
      return { kind: "news", told: { kind: "restart", at: null, card: null },
        text: `Ovis restarted while ${nameOf(task)} was open. Its worker is not stopped by that, and can still report. If that report is refused, its result is in its reply.\nNext: do not send it again. The command below follows it by its pane.` };
    }
    const row = roster.find(({ paneId }) => paneId === task.to);
    const status = row?.agent !== task.agent ? "gone" : row.displayStatus ?? row.status;
    if (row && status === "blocked") {
      // read before the card: a prompt that comes between the two is told again, never missed
      const at = await this.read((signal) => paneChange(client, row.paneId, signal));
      const asked = await this.read((signal) => askedIn(client, row.paneId, signal));
      const key = asked?.key ?? null;
      if (at === told.at ? key === null || key === told.card : key === null && !this.stays(task.id, `card:${at}`, CARD_MS)) return { kind: "runs", told, held: false, where: `${where}, asks` };
      return { kind: "news", told: { kind: "restart", at, card: key },
        text: `${nameOf(task)} ${askingOf(asked)}` };
    }
    const rests = status === "idle" || status === "done" || status === "failed";
    if (status === "gone" ? !this.stays(task.id, "gone", GONE_MS) : !rests || !this.stays(task.id, "rest", REST_MS)) {
      if (status !== "gone" && !rests) this.since.delete(task.id);
      return { kind: "runs", told: status === "working" ? { kind: "restart", at: null, card: null } : told, held: false, where };
    }
    return { kind: "news", told: { kind: "end" }, text: status === "gone"
      ? `${nameOf(task)} has no agent in its pane any more, and sent no report since Ovis restarted.\nNext: read what it left in its folder. If it moved, \`ovis sdk call sessions.list\` shows where it is (${RECOVERY}).`
      : `${nameOf(task)} is at rest without a report since Ovis restarted, which is no result.\nNext: read what it did and said: ${conversation(task)}` };
  }

  /** Whether `id` has read `what` for `ms`. */
  private stays(id: string, what: string, ms: number): boolean {
    const known = this.since.get(id);
    if (known?.what !== what) this.since.set(id, { what, at: this.now() });
    return known?.what === what && this.now() - known.at >= ms;
  }

  /** Returns at a change the host tells, at the next look where one is due, or when this run's time is over. */
  private async change(client: OvisClient, seen: readonly { readonly id: string; readonly seen: Seen }[]): Promise<void> {
    const over = new AbortController();
    const from = this.now();
    const signal = AbortSignal.any([this.signal, over.signal]);
    const held = seen.filter((each) => each.seen.kind === "runs" && each.seen.held);
    const looks = held.length > FOLLOW_WAITS || seen.some((each) => each.seen.kind === "runs" && !each.seen.held);
    const waits: Promise<unknown>[] = held.slice(0, FOLLOW_WAITS).map(({ id, seen }) => seen.kind === "runs" && seen.seq !== undefined ? client.browser.controlState(id, { after: seen.seq, signal }) : client.tasks.wait(id, { signal }));
    // the host ends each wait itself: one that does not come back went down with its link
    waits.push(this.pause(Math.min(looks ? FOLLOW_LOOK_MS : TASK_WAIT_MS + ANSWER_MS, Math.max(0, this.until - this.now())), signal));
    try {
      await Promise.race(waits);
    } catch (error) {
      const { kind, code } = toOvisError(error);
      // no place among the host's readers, or a record or a page that went meanwhile: the next round reads them all
      if (kind !== "busy" && code !== "task_missing" && code !== "browser_panel_closed") throw error;
      await this.pause(FOLLOW_LOOK_MS, this.signal);
    } finally {
      over.abort();
      await Promise.allSettled(waits);
    }
    if (this.now() - from < FOLLOW_LOOK_MS || held.length > 0) await this.pause(SETTLE_MS, this.signal);
  }
}

const lostInRestart = (task: NativeTask | undefined): boolean => !!task && !task.report && !running.has(task.state) && task.reason === "host_restarted";

/** What a worker asks its person: the card on its screen, or a web page that it handed over. `key` tells it from the next one. */
type Asked = { readonly key: string; readonly card: InteractivePrompt } | { readonly key: string; readonly reason: string };

/** null while neither can be read. A host that went away is seen by the next round. */
async function askedIn(client: OvisClient, paneId: string, signal: AbortSignal): Promise<Asked | null> {
  try {
    const { prompt: card } = await client.sessions.get(paneId).prompt({ signal });
    if (card) return { key: hashOf(card.id), card };
    // its page may stand beside another pane, or in a tab of its own: only the control says whose it is
    for (const { id } of await client.browser.list({ signal })) {
      const { control } = await client.browser.controlState(id, { signal }), last = control?.last_action;
      if (control?.holder === "person" && control.agent.pane_id === paneId && last?.kind === "hand-over") return { key: hashOf(`${id} ${last.at}`), reason: last.reason ?? "" };
    }
  } catch { /* told as one that cannot be read */ }
  return null;
}

function askingOf(asked: Asked | null, unsent?: string): string {
  if (asked && "reason" in asked) return `waits for its person in a web page that it handed over to them:\n${quoted(asked.reason)}\nNext: only they can use that page. Go on with the rest.`;
  return `${unsent ?? "asks its person something:"}\n${asked ? cardOf(asked.card) : "Ovis cannot read it: look at its tab."}\nNext: \`ovis sdk guide orchestration\` says who answers it.`;
}

/** When the host last saw the status of a pane of this PC change, which it keeps through its own restart. 0: it names no time. */
async function paneChange(client: OvisClient, paneId: string, signal: AbortSignal): Promise<number> {
  try {
    const { machines } = await client.machines.list({ signal });
    return machines.find(({ id }) => id === LOCAL_MACHINE)?.snapshot?.panes.find(({ pane_id }) => pane_id === paneId)?.changed_at ?? 0;
  } catch (error) {
    if (away(error)) throw error;
    return 0;
  }
}

/** Refusals that waiting does not change. Any other failure is taken for a host that is on its way down or up. */
const REFUSED: ReadonlySet<string> = new Set(["usage", "unauthorized", "forbidden", "not_found", "unsupported", "conflict"]);
function away(error: unknown): boolean {
  return !REFUSED.has(toOvisError(error).kind);
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    // a longer time than a timer holds is waited for in parts: the caller looks at its clock again
    const timer = setTimeout(done, Math.min(ms, 2 ** 31 - 1));
    if (signal.aborted) done();
    else signal.addEventListener("abort", done, { once: true });
  });
}

/** Follows the tasks until there is something to tell. Returns the exit code. */
export function followTasks(options: FollowOptions): Promise<number> {
  return new Follow(options).run();
}
