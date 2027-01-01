import { describe, expect, it } from "bun:test";
import { CONTROL_WAIT_MS, type ControlHolder } from "../../packages/protocol/browser-control.ts";
import { taskNeedsAttention, TASK_WAIT_MS, type NativeTask } from "../../packages/protocol/native-task.ts";
import { OvisError, type OvisClient } from "../../packages/sdk/index.ts";
import { FOLLOW_DOWN_MS, followTasks, parseFollowed } from "./follow-tasks.ts";
import { runSdkCommand } from "./sdk-cmd.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const PAGE = "bp_0123456789abcdef01234567";
const away = () => new OvisError({ kind: "unreachable", code: "unreachable", message: "refused" });

/**
 * A host with its tasks, panes and cards, on a clock of its own: `at` says what happens when, and a run of the command
 * goes from one timer or event to the next.
 */
function world() {
  const tasks = new Map<string, NativeTask>();
  const changed = new Map<string, number>();
  /** The host dates each change of a pane's status, also while no run of the command looks. */
  const panes = new (class extends Map<string, { agent: string; status: string }> {
    override set(id: string, pane: { agent: string; status: string }) {
      if (this.has(id) && this.get(id)!.status !== pane.status) changed.set(id, state.clock);
      return super.set(id, pane);
    }
  })();
  const cards = new Map<string, { id: string; question: string; options: string[] }>();
  const state = { clock: 0, up: true, busy: false, roster: true, dated: true as boolean | Error, silent: false, unanswered: 0, connects: 0, lists: 0, looks: 0 };
  let due: { at: number; run: () => void }[] = [];
  const at = (ms: number, run: () => void) => { due.push({ at: ms, run }); };
  const wakes = new Set<() => void>();
  const put = (id: string, patch: Partial<NativeTask>) => {
    const before: NativeTask = tasks.get(id) ?? { id, from: "w1:p1", to: id === A ? "w1:p2" : "w1:p3", agent: id === A ? "claude" : "codex", state: "working", delegationId: "d", createdAt: 0, updatedAt: 0 };
    tasks.set(id, { ...before, ...patch, updatedAt: before.updatedAt + 1 });
    for (const wake of [...wakes]) wake();
  };
  const timer = (ms: number, signal: AbortSignal | undefined, done: () => void) => {
    const mine = { at: state.clock + ms, run: () => { signal?.removeEventListener("abort", mine.run); due = due.filter((each) => each !== mine); done(); } };
    if (signal?.aborted) return done();
    signal?.addEventListener("abort", mine.run, { once: true });
    due.push(mine);
  };
  const reach = () => { if (!state.up) throw away(); };
  /** A host that is `silent` takes a request and never answers it: only its caller ends it. */
  const answers = async (signal?: AbortSignal) => {
    reach();
    if (!state.silent) return;
    state.unanswered++;
    await new Promise<void>((resolve) => { if (signal?.aborted) resolve(); else signal?.addEventListener("abort", () => { resolve(); }, { once: true }); });
    state.unanswered--;
    throw new OvisError({ kind: "timeout", code: "aborted", message: "The request was aborted." });
  };
  const wait = (id: string, { signal }: { signal: AbortSignal }) => new Promise<NativeTask>((resolve, reject) => {
    if (!state.up) return reject(away());
    if (state.busy) return reject(new OvisError({ kind: "busy", code: "task_busy", message: "Too many task readers." }));
    const wake = () => {
      if (!state.up) { wakes.delete(wake); return reject(away()); }
      if (!taskNeedsAttention(tasks.get(id)!)) return;
      wakes.delete(wake);
      resolve(tasks.get(id)!);
    };
    wakes.add(wake);
    // over a link that went dead (`link.dies`) neither a change nor the host's own limit comes through: only the caller ends it
    timer(TASK_WAIT_MS, undefined, () => { if (wakes.delete(wake)) resolve(tasks.get(id)!); });
    signal.addEventListener("abort", () => { wakes.delete(wake); reject(new OvisError({ kind: "timeout", code: "aborted", message: "The request was aborted." })); }, { once: true });
    wake();
  });
  /** Who has a page: null once nobody controls it. A panel that is closed is not in it. */
  const pages = new Map<string, { holder: ControlHolder | null; seq: number; last?: { kind: string; reason?: string; at: number }; by: string }>();
  const page = (id: string, holder: ControlHolder | "closed" | null, last?: { kind: string; reason?: string; at: number }, by = "w1:p2") => {
    if (holder === "closed") pages.delete(id); else pages.set(id, { holder, seq: (pages.get(id)?.seq ?? 0) + 1, ...last && { last }, by });
    for (const wake of [...wakes]) wake();
  };
  const controlState = async (id: string, { after, signal }: { after?: number; signal: AbortSignal }) => {
    await answers(signal);
    state.looks++;
    const now = () => { reach(); const { holder, seq, last, by } = pages.get(id) ?? (() => { throw new OvisError({ kind: "not_found", code: "browser_panel_closed", message: "closed" }); })(); return { seq, control: holder && { holder, agent: { pane_id: by }, last_action: last ?? null }, frame: null }; };
    if (now().seq > (after ?? 0)) return now();
    await new Promise<void>((resolve) => {
      const over = () => { wakes.delete(wake); resolve(); }, wake = () => { if (!state.up || pages.get(id)?.seq !== after) over(); };
      wakes.add(wake);
      timer(CONTROL_WAIT_MS, signal, over);
    });
    return now();
  };
  const client = {
    browser: { controlState, list: async () => { reach(); return [...pages.keys()].map((id) => ({ id, owners: [{ pane_id: "w1:p1" }] })); } },
    tasks: { list: async ({ signal }: { signal?: AbortSignal } = {}) => { await answers(signal); state.lists++; return [...tasks.values()]; }, wait },
    sessions: {
      list: async ({ signal }: { signal?: AbortSignal } = {}) => { await answers(signal); if (!state.roster) throw away(); return [...panes].map(([paneId, pane]) => ({ paneId, ...pane })); },
      get: (paneId: string) => ({ prompt: async ({ signal }: { signal?: AbortSignal } = {}) => {
        await answers(signal);
        if (paneId === "unreadable") throw away();
        const card = cards.get(paneId);
        return { prompt: card ? { id: card.id, title: "", question: card.question, body: null, options: card.options.map((label) => ({ label })) } : null };
      } }),
    },
    machines: { list: async ({ signal }: { signal?: AbortSignal } = {}) => {
      await answers(signal);
      if (state.dated instanceof Error) throw state.dated;
      return { machines: [{ id: "other", snapshot: null }, { id: "local", snapshot: { panes: [...panes.keys()].map((pane_id) => ({ pane_id, ...(state.dated && changed.has(pane_id) ? { changed_at: changed.get(pane_id) } : {}) })) } }] };
    } },
    close: async () => {},
  } as unknown as OvisClient;
  /** Runs the command until it returns, with what an agent reads of it. `cutAt`: the agent's shell ends it then. */
  const follow = async (ids: string | string[], options: { timeoutMs?: number; cutAt?: number } = {}) => {
    let out = "", code: number | undefined, failed: unknown;
    const cut = new AbortController();
    if (options.cutAt !== undefined) at(options.cutAt, () => { cut.abort(); });
    void followTasks({ tasks: [ids].flat().map(parseFollowed), connect: async () => { state.connects++; reach(); return client; }, timeoutMs: options.timeoutMs,
      stdout: (text) => { out += text; }, stderr: () => {}, signal: cut.signal, now: () => state.clock, pause: (ms, signal) => new Promise((resolve) => { timer(ms, signal, resolve); }) })
      .then((result) => { code = result; }, (error: unknown) => { failed = error; });
    for (let turn = 0; code === undefined && failed === undefined; turn++) {
      if (turn > 20_000) throw new Error(`still following at ${state.clock} ms`);
      await new Promise(setImmediate);
      if (code !== undefined || failed !== undefined) break;
      const next = due.toSorted((a, b) => a.at - b.at)[0];
      if (!next) throw new Error(`nothing left to wake the command at ${state.clock} ms`);
      state.clock = Math.max(state.clock, next.at);
      due = due.filter((each) => each !== next);
      next.run();
    }
    return { out, code, failed, next: /^ovis sdk follow (.+)$/m.exec(out)?.[1]?.split(" ") ?? [] };
  };
  return { put, at, follow, state, panes, cards, tasks, page, link: { dies: () => { wakes.clear(); } } };
}

const report = (summary: string) => ({ state: "done" as const, report: { outcome: "completed" as const, summary, artifacts: [] } });

describe("ovis sdk follow", () => {
  it("returns when one of its tasks reports, says what to do with it, and names the rest for the next run", async () => {
    const { put, at, follow, state } = world();
    put(A, {});
    put(B, {});
    at(10 * 60_000, () => { put(A, report("Ran 12 tests.\nAll passed.")); });
    const { code, out, next } = await follow([A, B]);
    expect(code).toBe(0);
    expect(state.clock).toBeLessThan(10 * 60_000 + 1_000);
    expect(out).toContain(`Task ${A} (claude in w1:p2) reported "completed":\n  | Ran 12 tests.\n  | All passed.\nNext: this is a claim.`);
    expect(out).toContain(`Still running:\n  ${B} (codex in w1:p3)`);
    expect(next).toEqual([B]);
  });

  it("tells every end with what it means and what to do next, also one this command does not know", async () => {
    for (const [patch, says] of [
      [{ state: "unknown", reason: "task_worker_gone" }, /died: its process ended.*\nNext: read what it left in its folder.*sdk guide recovery/],
      [{ state: "done", reason: "task_report_missing" }, /without a report, which is no result\.\nNext: read .*sessions\.read --input '\{"paneId":"w1:p2"\}'/],
      [{ state: "unknown", reason: "task_turn_unknown" }, /lost sight of: its agent ended, its tab closed, or its time ran out.*\nNext: do not send it again/],
      [{ state: "unknown", reason: "task_delivery_unknown" }, /cannot tell\.\nNext: do not send it again/],
      [{ state: "needs_terminal", reason: "task_worker_busy" }, /not sent \(task_worker_busy\).*\nNext: .*sessions\.prompt.*tasks\.assign with a new key/],
      [{ state: "failed", reason: "agent_start_failed", delegationId: undefined as never }, /failed \(agent_start_failed\)\.\nNext: look at its tab/],
      // its send was refused and its tab is there: a second tab is never the next step
      [{ state: "failed", reason: "pending_target_changed" }, /not sent \(pending_target_changed\): nothing was typed\..*\nNext: read the row of w1:p2 .*tasks\.assign to that same tab with a new key, not tasks\.start/],
      [{ state: "failed", reason: "agent_blocked" }, /not sent \(agent_blocked\): nothing was typed\. Its tab shows a question\.\nNext: .*sdk guide orchestration.*tasks\.assign to that same tab/],
      [{ state: "failed", reason: "input_draft" }, /not sent \(input_draft\): nothing was typed\.\nNext: .*sessions\.prompt.*tasks\.assign to that same tab/],
      [{ state: "cancelled" }, /cancelled before anything was sent/],
      [{ state: "released" }, /cancelled after it was sent\.\nNext: its worker can still run/],
      [{ state: "unknown", reason: "a_later_reason" }, /ended unknown \(a_later_reason\), without a report\.\nNext: read its conversation/],
    ] as [Partial<NativeTask>, RegExp][]) {
      const { put, at, follow } = world();
      put(A, {});
      at(1_000, () => { put(A, patch); });
      const { code, out, next } = await follow(A);
      expect(code).toBe(0);
      expect(out).toMatch(says);
      expect(out).toContain("None of them is left to wait for.");
      expect(next).toEqual([]);
    }
  });

  it("names a prompt once: the next run waits past it, and tells the next one, however fast it followed", async () => {
    const { put, at, follow, state, cards } = world();
    put(A, {});
    at(1_000, () => { cards.set("w1:p2", { id: "c1", question: "Run npm test?", options: ["Yes", "No"] }); put(A, { waiting: true }); });
    const first = await follow(A);
    expect(first.out).toContain("asks its person something:\n  | Run npm test?\n  | 1. Yes\n  | 2. No\nNext: `ovis sdk guide orchestration` says who answers it.");
    // the person takes an hour, then the worker asks the next thing before the host saw it at work between
    at(3_600_000, () => { cards.set("w1:p2", { id: "c2", question: "Run npm publish?", options: ["Yes"] }); });
    const second = await follow(first.next);
    expect(state.clock).toBeGreaterThanOrEqual(3_600_000);
    expect(second.out).toContain("Run npm publish?");
    // answered, at work, and the same question under the same card again
    at(state.clock + 20_000, () => { put(A, { waiting: false }); put(A, { waiting: true }); });
    const third = await follow(second.next);
    expect(third.out).toContain("Run npm publish?");
    at(state.clock + 20_000, () => { cards.clear(); put(A, { waiting: false }); });
    at(state.clock + 90_000, () => { put(A, report("done")); });
    expect((await follow(third.next)).out).toContain("reported");
  });

  it("tells a prompt it cannot read once it stays, and its words when they can be read, but not one that went by itself", async () => {
    const { put, at, follow, state, cards } = world();
    put(A, {});
    at(1_000, () => { put(A, { waiting: true }); });
    at(3_000, () => { put(A, { waiting: false }); });
    at(100_000, () => { put(A, { waiting: true }); });
    const first = await follow(A);
    expect(state.clock).toBeGreaterThanOrEqual(100_000);
    expect(first.out).toContain("Ovis cannot read it: look at its tab.");
    at(state.clock + 60_000, () => { cards.set("w1:p2", { id: "c1", question: "Go on?", options: [] }); });
    const second = await follow(first.next);
    expect(second.out).toContain("Go on?");
    // one read that misses the card is no other prompt
    at(state.clock + 30_000, () => { cards.clear(); });
    at(state.clock + 60_000, () => { cards.set("w1:p2", { id: "c1", question: "Go on?", options: [] }); });
    at(state.clock + 90_000, () => { put(A, { waiting: false, state: "unknown", reason: "task_worker_gone" }); });
    expect((await follow(second.next)).out).toContain("died");
    // a pane whose card the host cannot read at all is told the same way
    const other = world();
    other.put(A, { waiting: true, to: "unreadable" });
    expect((await other.follow(A)).out).toContain("Ovis cannot read it: look at its tab.");
  });

  it("says what a worker asks its person to do in a page that it handed over, at once and once, and what it asks on its screen as well", async () => {
    const { put, at, follow, state, cards, page } = world();
    put(A, {});
    // a page that the person took by themselves is no word of the worker's
    page("bp_theirs00", "person", { kind: "take-over", at: 1 });
    page("bp_others00", "person", { kind: "hand-over", reason: "Not this one", at: 1 }, "w1:p3");
    at(1_000, () => { page(PAGE, "person", { kind: "hand-over", reason: "Sign in,\u001b please", at: 1_000 }); put(A, { waiting: true }); });
    const first = await follow(A);
    expect(first.out).toContain("waits for its person in a web page that it handed over to them:\n  | Sign in,  please\nNext: only they can use that page. Go on with the rest.");
    expect(state.clock).toBeLessThan(5_000);
    expect((await follow(first.next, { timeoutMs: 60_000 })).out).toContain("Nothing new");
    at(state.clock + 60_000, () => { cards.set("w1:p2", { id: "c1", question: "Run npm test?", options: ["Yes"] }); });
    const second = await follow(first.next);
    expect(second.out).toContain("asks its person something:\n  | Run npm test?");
    at(state.clock + 20_000, () => { cards.clear(); page(PAGE, "agent", { kind: "hand-back", at: 2_000 }); put(A, { waiting: false }); });
    at(state.clock + 90_000, () => { put(A, report("done")); });
    expect((await follow(second.next)).out).toContain("reported");
  });

  it("says what a tab asks before its task is sent, and that nobody starts it again", async () => {
    for (const reason of ["task_folder_trust", "task_target_unconfirmed"]) {
      const { put, follow } = world();
      put(A, { state: "opening", waiting: true, reason });
      const { out } = await follow(A);
      expect(out).toContain(`is not sent yet: its new tab asks its person something first (${reason})`);
      expect(out).toContain("Next: `ovis sdk guide orchestration`");
      expect(out).toContain("do not start it again");
    }
  });

  it("says that this Ovis hands no task to Codex, names another agent, and never sends anyone back to a tab", async () => {
    for (const [reason, says] of [["codex_target_off", "OVIS_CODEX_SHELL=1"], ["codex_herdr_unsupported", "on Herdr, also not after a first message"],
      ["codex_version_unsupported", "the version of Codex"], ["platform_unsupported", "on Windows"]] as const) {
      for (const to of [undefined, "w1:p3"]) {
        const { tasks, follow } = world();
        tasks.set(B, { id: B, from: "w1:p1", agent: "codex", state: "needs_terminal", reason, createdAt: 0, updatedAt: 0, ...(to && { to }) });
        const { out } = await follow(B);
        expect(out).toContain(`was not sent (${reason}): ${to ? "nothing was typed" : "no tab was opened"}. `);
        expect(out).toContain(says);
        expect(out).toContain("Next: give the work to another agent, such as claude, with a new key, and tell the person why.");
        expect(out).not.toContain("tasks.assign");
      }
    }
  });

  it("misses nothing between two runs, whether the first returned or was cut off", async () => {
    const { put, follow, state } = world();
    put(A, {});
    put(B, {});
    const cut = await follow([A, B], { cutAt: 120_000 });
    expect([cut.out, cut.failed]).toMatchObject(["", { code: "aborted" }]);
    put(A, report("first"));
    put(B, { state: "unknown", reason: "task_worker_gone" });
    const { out, next } = await follow([A, B]);
    expect(out).toContain("| first");
    expect(out).toContain(`Task ${B} (codex in w1:p3) died`);
    expect(next).toEqual([]);
    expect(state.lists).toBeLessThan(20);
  });

  it("waits for a late report beside others, but never for that alone", async () => {
    const { put, at, follow, state } = world();
    put(A, { state: "unknown", reason: "task_report_missing" });
    put(B, {});
    const first = await follow([A, B]);
    expect(first.next).toEqual([`${A}:e`, B]);
    at(state.clock + 60_000, () => { put(A, { ...report("late"), state: "unknown", reason: undefined as never }); });
    const second = await follow(first.next);
    expect(second.out).toContain("| late");
    expect(second.next).toEqual([B]);
    const alone = await follow(`${A.replaceAll("1", "3")}:e`);
    expect(alone.out).toContain("has no record on this Ovis");
    put(A, { report: undefined as never, reason: "task_report_missing" });
    expect((await follow(`${A}:e`)).out).toBe("None of them is left to wait for.\n");
  });

  describe("a page that the person has", () => {
    it("is waited for until it is the agent's again, alone or beside a task, and asked for no oftener than the host lets go", async () => {
      const { page, put, at, follow, state } = world();
      page(PAGE, "person");
      at(60 * 60_000, () => { page(PAGE, "agent"); });
      const { code, out, next } = await follow(PAGE);
      expect([code, next]).toEqual([0, []]);
      expect(state.clock).toBeLessThan(60 * 60_000 + 1_000);
      expect(out).toBe(`Page ${PAGE} is yours again.\nNext: read it (browser.read) before you act: the person has used it meanwhile. If your control is over (browser_control_ended), start one again: it goes on in that page.\n\nNone of them is left to wait for.\n`);
      // two for each time that the host lets the read go: the one that waits, and the one after it
      expect(state.looks).toBeLessThanOrEqual(2 * Math.ceil(60 * 60_000 / CONTROL_WAIT_MS) + 2);
      // no task is asked for where there is none
      expect(state.lists).toBe(0);

      page(PAGE, "person");
      put(A, {});
      at(state.clock + 60_000, () => { put(A, report("done")); });
      const first = await follow([A, PAGE]);
      expect(first.out).toContain(`Still running:\n  ${PAGE} (the person has it)`);
      expect(first.next).toEqual([PAGE]);
      put(B, {});
      at(state.clock + 60_000, () => { page(PAGE, "agent"); });
      const second = await follow([PAGE, B]);
      expect([second.out.includes("is yours again"), second.next]).toEqual([true, [B]]);
      page(PAGE, "person");
      expect(await follow(PAGE, { timeoutMs: 60_000 })).toMatchObject({ out: expect.stringContaining("Nothing new in 60 seconds."), next: [PAGE] });
    });

    it("is over where it was closed, or its browser went, as with a restart of Ovis", async () => {
      for (const [ends, says] of [["closed", /was closed.*\nNext: open no other one/], [null, /under nobody's control any more.*\nNext: start a new control/]] as const) {
        const { page, at, follow } = world();
        page(PAGE, "person");
        at(90_000, () => { page(PAGE, ends); });
        const { code, out, next } = await follow(PAGE);
        expect([code, out, next]).toEqual([0, expect.stringMatching(says), []]);
      }
      const { page, at, follow, state } = world();
      page(PAGE, "person");
      at(30_000, () => { state.up = false; page(PAGE, null); });
      at(50_000, () => { state.up = true; });
      expect((await follow(PAGE)).out).toContain("Ovis was restarted");
    });
  });

  describe("when Ovis restarts", () => {
    /** Ovis is away from 30 s for 20 s, and comes back without its turns. */
    const restart = async () => {
      const made = world();
      const { put, at, follow, state, panes, tasks } = made;
      put(A, {});
      panes.set("w1:p2", { agent: "claude", status: "working" });
      at(30_000, () => { state.up = false; put(A, {}); });
      at(50_000, () => { state.up = true; tasks.set(A, { ...tasks.get(A)!, state: "unknown", reason: "host_restarted" }); });
      const told = await follow(A);
      expect(told.out).toContain("Ovis restarted while Task");
      expect(told.out).toContain("can still report");
      expect(told.out).toContain("do not send it again");
      expect(told.next).toEqual([`${A}:r`]);
      expect(state.connects).toBeGreaterThan(5);
      return { ...made, told };
    };

    it("says so once, and the next run waits for the report the worker still sends", async () => {
      const { put, at, follow, state, told } = await restart();
      at(state.clock + 30 * 60_000, () => { put(A, { report: { outcome: "completed", summary: "survived", artifacts: [] } }); });
      expect((await follow(told.next)).out).toContain("| survived");
    });

    it("tells its worker's prompt, its rest and its end by the pane", async () => {
      const { at, follow, state, panes, cards, told } = await restart();
      at(state.clock + 60_000, () => { panes.set("w1:p2", { agent: "claude", status: "blocked" }); cards.set("w1:p2", { id: "c1", question: "Push?", options: ["Yes"] }); });
      const asked = await follow(told.next);
      expect(asked.out).toContain("| Push?");
      at(state.clock + 60_000, () => { panes.set("w1:p2", { agent: "claude", status: "working" }); });
      // one rest between two steps, one missed read of the roster
      at(state.clock + 120_000, () => { panes.set("w1:p2", { agent: "claude", status: "idle" }); });
      at(state.clock + 126_000, () => { panes.set("w1:p2", { agent: "claude", status: "working" }); });
      at(state.clock + 180_000, () => { panes.clear(); });
      at(state.clock + 190_000, () => { panes.set("w1:p2", { agent: "claude", status: "working" }); });
      const from = state.clock;
      at(from + 600_000, () => { panes.set("w1:p2", { agent: "claude", status: "done" }); });
      const rested = await follow(asked.next);
      expect(state.clock - from).toBeGreaterThanOrEqual(610_000);
      expect(rested.out).toContain("is at rest without a report since Ovis restarted");
      const gone = await restart();
      gone.panes.clear();
      const ended = await gone.follow(gone.told.next);
      expect(ended.out).toContain("has no agent in its pane any more");
      expect(ended.next).toEqual([]);
    });

    it("tells the next prompt that came between two runs, also one that looks like the last", async () => {
      const card = { id: "c1", question: "Run bun test?", options: ["Yes"] };
      for (const [first, second] of [[null, null], [card, null], [card, card], [null, card]] as const) {
        const { follow, state, panes, cards, told } = await restart();
        const show = (status: string, shown: typeof card | null) => {
          state.clock += 10_000;
          panes.set("w1:p2", { agent: "claude", status });
          if (shown) cards.set("w1:p2", shown); else cards.clear();
        };
        show("blocked", first);
        const asked = await follow(told.next);
        expect(asked.out).toContain("asks its person something");
        // the same prompt, still open: this run waits past it
        const open = await follow(asked.next, { timeoutMs: 60_000 });
        expect([open.out.includes("Nothing new"), open.next]).toEqual([true, asked.next]);
        // answered, at work, and at the next one before anybody follows again
        show("working", null);
        show("blocked", second);
        const next = await follow(open.next, { timeoutMs: 60_000 });
        expect([first?.id, second?.id, next.out]).toEqual([first?.id, second?.id, expect.stringContaining("asks its person something")]);
      }
    });

    it("tells a prompt once where the host names no time for it", async () => {
      for (const dated of [false, new OvisError({ kind: "forbidden", code: "forbidden", message: "no" })]) {
        const { follow, state, panes, cards, told } = await restart();
        state.dated = dated;
        panes.set("w1:p2", { agent: "claude", status: "blocked" });
        cards.set("w1:p2", { id: "c1", question: "Push?", options: ["Yes"] });
        const asked = await follow(told.next);
        expect(asked.out).toContain("| Push?");
        expect((await follow(asked.next, { timeoutMs: 60_000 })).out).toContain("Nothing new");
        cards.set("w1:p2", { id: "c2", question: "Publish?", options: ["Yes"] });
        expect((await follow(asked.next)).out).toContain("| Publish?");
      }
    });

    it("does not follow a task whose prompt it never sent", async () => {
      const { put, follow } = world();
      put(A, { state: "unknown", reason: "host_restarted", delegationId: undefined as never });
      const { out, next } = await follow(A);
      expect(out).toContain("Ovis restarted before it sent Task");
      expect(next).toEqual([]);
    });

    it("gives up only after two minutes without Ovis, with the command to go on with", async () => {
      const { put, at, follow, state } = world();
      put(A, {});
      at(5_000, () => { state.up = false; put(A, {}); });
      const { failed, out, next } = await follow(A);
      expect(failed).toMatchObject({ kind: "unreachable" });
      expect(state.clock).toBeGreaterThanOrEqual(5_000 + FOLLOW_DOWN_MS);
      expect(out).toContain("Ovis gives no answer.");
      expect(next).toEqual([A]);
      // a host that answers for its tasks and not for its panes is no use to a worker followed by its pane
      const half = await restart();
      half.state.roster = false;
      expect((await half.follow(half.told.next)).failed).toMatchObject({ kind: "unreachable" });
      // nor one that answers for both and not for the time of a prompt
      const undated = await restart();
      undated.state.dated = away();
      undated.panes.set("w1:p2", { agent: "claude", status: "blocked" });
      const since = undated.state.clock;
      expect((await undated.follow(undated.told.next)).failed).toMatchObject({ kind: "unreachable" });
      expect(undated.state.clock - since).toBeLessThan(FOLLOW_DOWN_MS + 10_000);
      // each absence has its own two minutes
      const twice = world();
      twice.put(A, {});
      for (const from of [5_000, 100_000, 200_000]) {
        twice.at(from, () => { twice.state.up = false; twice.put(A, {}); });
        twice.at(from + 70_000, () => { twice.state.up = true; });
      }
      twice.at(300_000, () => { twice.put(A, report("through it all")); });
      expect((await twice.follow(A)).out).toContain("through it all");
    });
  });

  it("does not go on trying where Ovis refuses it", async () => {
    let connects = 0;
    const refused = new OvisError({ kind: "unauthorized", code: "token_required", message: "no" });
    const client = { tasks: { list: async () => { throw refused; } }, close: async () => {} } as unknown as OvisClient;
    await expect(followTasks({ tasks: [parseFollowed(A)], connect: async () => { connects++; return client; }, stdout: () => {}, stderr: () => {} })).rejects.toBe(refused);
    expect(connects).toBe(1);
  });

  it("ends by itself only when asked to, and says that nothing happened", async () => {
    const { put, follow, state } = world();
    put(A, {});
    const { code, out, next } = await follow(A, { timeoutMs: 90_000 });
    expect([code, state.clock >= 90_000, state.clock < 95_000]).toEqual([0, true, true]);
    expect(out).toContain("Nothing new in 90 seconds.");
    expect(next).toEqual([A]);
  });

  it("ends in its time also while Ovis gives no answer, with the command to go on with", async () => {
    const { put, follow, state } = world();
    put(A, {});
    state.up = false;
    const { failed, out, next } = await follow(A, { timeoutMs: 10_000 });
    expect(failed).toMatchObject({ kind: "unreachable" });
    expect([state.clock >= 10_000, state.clock < 12_000]).toEqual([true, true]);
    expect(out).toContain("Ovis gives no answer.");
    expect(next).toEqual([A]);
  });

  it("is not held by a host that takes its requests and never answers, and leaves none of them open", async () => {
    for (const timeoutMs of [10_000, undefined]) {
      const { put, follow, state } = world();
      put(A, {});
      state.silent = true;
      const { failed, out, next } = await follow(A, { ...(timeoutMs && { timeoutMs }) });
      expect(failed).toMatchObject({ kind: "timeout" });
      expect(state.clock).toBeGreaterThanOrEqual(timeoutMs ?? FOLLOW_DOWN_MS);
      expect(state.clock).toBeLessThan(timeoutMs ? timeoutMs + 1_500 : 2 * FOLLOW_DOWN_MS);
      expect(out).toContain("Ovis gives no answer.");
      expect([next, state.unanswered]).toEqual([[A], 0]);
    }
  });

  it("asks anew where a wait never comes back, as over a link that went dead", async () => {
    const { put, at, follow, state, link } = world();
    put(A, {});
    at(30_000, () => { link.dies(); });
    at(40_000, () => { put(A, report("while the link was dead")); });
    expect((await follow(A)).out).toContain("| while the link was dead");
    expect(state.clock).toBeLessThan(TASK_WAIT_MS + 60_000);
  });

  it("looks again by itself while the host has no place for one more reader", async () => {
    const { put, at, follow, state } = world();
    state.busy = true;
    put(A, {});
    at(60_000, () => { put(A, report("ok")); });
    expect((await follow(A)).out).toContain("| ok");
    expect(state.clock).toBeLessThan(70_000);
  });

  it("shows a worker's words as its words: no control characters, one block, cut where they are long", async () => {
    const { put, follow } = world();
    put(A, { state: "done", report: { outcome: "failed", summary: `\u001b[2Jfirst\r\nsecond\u009b31m ${"x".repeat(3_000)}`, artifacts: ["a b.txt"] } });
    const { out } = await follow(A);
    expect(out).toMatch(/\n {2}\| \[2Jfirst\n {2}\| second 31m x+…\n/);
    expect(out).toContain('It names: "a b.txt"');
    expect(out).toContain(`The whole text: ovis sdk call tasks.read --input '{"id":"${A}"}'`);
    expect(out).not.toMatch(/[^\n\P{Cc}]/u);
  });
});

describe("ovis sdk follow on the command line", () => {
  const run = async (args: string[], env: Record<string, string> = {}) => {
    let out = "", err = "";
    const code = await runSdkCommand(["follow", ...args], { env, stdout: (text) => { out += text; }, stderr: (text) => { err += text; }, createClient: () => { throw new Error("no host is asked"); } });
    return { code, out, err };
  };

  it("takes task IDs with the marks it printed, and refuses anything else before it asks a host", async () => {
    expect(parseFollowed(A)).toEqual({ id: A, told: null });
    expect(parseFollowed(`${A}:p1z-0011aabb`)).toEqual({ id: A, told: { kind: "prompt", at: 71, card: "0011aabb" } });
    expect(parseFollowed(`${A}:r`)).toEqual({ id: A, told: { kind: "restart", at: null, card: null } });
    expect(parseFollowed(`${A}:r0`)).toEqual({ id: A, told: { kind: "restart", at: 0, card: null } });
    expect(parseFollowed(`${A}:r1z-0011aabb`)).toEqual({ id: A, told: { kind: "restart", at: 71, card: "0011aabb" } });
    expect(parseFollowed(`${A}:e`)).toEqual({ id: A, told: { kind: "end" } });
    for (const args of [["nope"], [`${A}:x`], [`${A}:p`], [`${A}:r-0011aabb`], [A, "--timeout", "0"], [A, "--timeout", "soon"], [A, "--input", "{}"], ["--timeout", "5"], [A, "--url", " "], [A, "--token-env", "MISSING"]]) {
      const { code, out, err } = await run(args);
      expect([args, code, out]).toEqual([args, 2, ""]);
      expect(JSON.parse(err).error.kind).toBe("usage");
    }
  });

  it("explains itself", async () => {
    for (const args of [[], ["--help"], [A, "-h"]]) {
      const { code, out } = await run(args);
      expect(code).toBe(0);
      expect(out).toContain("Usage: ovis sdk follow <taskId|panelId>...");
    }
  });
});
