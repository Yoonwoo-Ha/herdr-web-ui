import { afterAll, expect, it } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Pane, Task } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { Rests } from "./rests.ts";
import type { Runtime } from "./runtime.ts";

const root = mkdtempSync(join(tmpdir(), "rests-"));
afterAll(() => rmSync(root, { recursive: true }));

/** What the list, the work beside the chat and the question before a pane is closed tell of an agent at rest whose record this is. */
async function atRest(id: string, record: string): Promise<{ row: Pane; tasks: Task[]; closes: boolean | "unknown" }> {
  const agent = agentOf(id)!, runtime = { kind: "herdr", tellsBackground: true, running: async () => ({ folder: root, processes: [], session: null }), screen: async () => "" } as unknown as Runtime, chats = new Chats(runtime);
  chats.find = async () => ({ terminal: "", folder: root, processes: [], agent, program: undefined, chat: { record, conversation: "one", records: agent.records!, agrees: true, sure: true } });
  const [row] = await new Rests(runtime, chats).of([{ kind: "pane", id: "p", title: "Shop", folder: root, agent: { id, name: agent.name }, status: "done" }], new Map([["p", "1"]]));
  return { row: row!, tasks: (await chats.work("p")).tasks, closes: (await chats.closes("p")).goesOn };
}

const TAG = "<system-reminder>", END = "</system-reminder>";
const words = fc.oneof(fc.string({ minLength: 1, maxLength: 30 }), fc.constantFrom("Monitor \"watch\" ended", "<system-", "a <b> c", END, "빌드가\n끝났어요")).map((text) => text.trim()).filter(Boolean);
/** What happens to Grok, one after the other, each so many seconds after the one before. */
const event = fc.record({
  after: fc.integer({ min: 1, max: 90 }),
  /** So much was printed before that that nobody reads any further back. It takes its time, so only an example has it. */
  far: fc.constant<boolean>(false),
  is: fc.oneof(
    fc.record({ kind: fc.constant("asked" as const), text: words.filter((text) => !text.startsWith(TAG)) }),
    // Grok tells itself that something has ended, in the place of a person, and in as many parts as it likes
    fc.record({ kind: fc.constant("told" as const), text: words, cuts: fc.array(fc.nat({ max: 60 }), { maxLength: 3 }) }),
    // herdr-core types there as a person does
    fc.record({ kind: fc.constant("noted" as const), text: fc.constantFrom('<hc from="t7 docs">The docs are written.</hc>', "<hc>t3 exited (signal 1). Read: hc read t3</hc>\n<hc>t4 is blocked (waiting)</hc>") }),
    fc.record({ kind: fc.constant("starts" as const), what: fc.constantFrom("bash", "monitor", "subagent"), about: words }),
    fc.record({ kind: fc.constant("ends" as const), which: fc.nat({ max: 5 }), how: fc.constantFrom("completed", "failed", "timed_out", "cancelled", "killed") }),
    // what is over leaves its list at some time
    fc.record({ kind: fc.constant("tidies" as const) }),
    fc.record({ kind: fc.constant("answers" as const) }),
    // the program is another one from here on, whose list begins anew
    fc.record({ kind: fc.constant("restarts" as const), says: fc.boolean() }),
  ),
}, { requiredKeys: ["after", "is"] });
const HOW: Readonly<Record<string, Task["state"]>> = { completed: "done", failed: "failed", timed_out: "failed", cancelled: "cancelled", killed: "cancelled" };

let made = 0;
it("keeps Grok at work as long as something goes on that it started since a person last wrote, by the newest list it wrote of that, whatever it told itself or herdr-core typed into it meanwhile, and in how many parts (#3436, #4879, #4929, #4050)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(event, { maxLength: 14 }), fc.boolean(), fc.nat(), fc.boolean(), async (events, indexed, cut, reads) => {
    const file = join(root, `${++made}.jsonl`), lines: string[] = [];
    // an agent is not held at work for longer than half an hour after its turn
    let time = Date.now() - 25 * 60_000, index = 0, since = 0, asked = 0, tasks: { task_id: string; kind: string; display_command: string; status: string; started_at: string; ended_at?: string }[] = [];
    const add = (update: object): void => { lines.push(`${JSON.stringify({ timestamp: Math.floor(time / 1_000), timestamp_us: time * 1_000, method: "session/update", params: { sessionId: `s${made}`, update, _meta: { agentTimestampMs: time } } })}\n`); };
    const says = (...parts: string[]): void => { for (const text of parts) add({ sessionUpdate: "user_message_chunk", content: { type: "text", text }, ...indexed && { _meta: { promptIndex: index } } }); index++; };
    const answers = (): void => { add({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Yes" } }); add({ sessionUpdate: "turn_completed", stop_reason: "end_turn" }); };
    const lists = (): void => add({ sessionUpdate: "background_tasks", tasks });
    says("Begin");
    asked = time;
    for (const { after, far, is } of events) {
      time += after * 1_000;
      if (far) add({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "x".repeat(17 * 1024 * 1024) } });
      if (is.kind === "asked") { says(is.text); asked = time; answers(); }
      else if (is.kind === "told") {
        const all = `${TAG}${is.text}${END}`, at = [0, ...is.cuts.map((cut) => cut % all.length).toSorted((a, b) => a - b), all.length];
        says(...at.slice(1).map((end, n) => all.slice(at[n], end)).filter(Boolean));
        answers();
      } else if (is.kind === "noted") { says(is.text); answers(); }
      else if (is.kind === "starts") { tasks = [...tasks, { task_id: `t${lines.length}`, kind: is.what, display_command: is.about, status: "running", started_at: new Date(time).toISOString() }]; lists(); }
      else if (is.kind === "ends") { const open = tasks.filter(({ status }) => status === "running"), ended = open[is.which % open.length]; tasks = tasks.map((task) => task === ended ? { ...task, status: is.how, ended_at: new Date(time).toISOString() } : task); lists(); }
      else if (is.kind === "tidies") { tasks = tasks.filter(({ status }) => status === "running"); lists(); }
      else if (is.kind === "answers") answers();
      else { since = time; tasks = []; if (is.says) lists(); }
    }
    // whoever has followed it knows the same as whoever begins now
    const at = cut % (lines.length + 1), { records } = agentOf("grok")!;
    writeFileSync(file, lines.slice(0, at).join(""));
    for (const far of [false, true]) await records!.work!(file, far);
    appendFileSync(file, lines.slice(at).join(""));
    // and whoever reads the chat meanwhile changes nothing for them
    if (reads) await records!.read(file, { files: true });
    const work = await records!.work!(file, true), runs = tasks.filter(({ status }) => status === "running"), behind = runs.some(({ started_at: at }) => Date.parse(at) >= asked);
    expect(work.goesOn(since).background === true).toBe(behind);
    const named = (id: string, title: string, began: number | null): string => JSON.stringify([id, title, began]);
    expect(new Set(work.tasks(since).flatMap(({ id, title, began, state }) => state === "runs" ? named(id, title, began) : []))).toEqual(new Set(runs.map((task) => named(task.task_id, task.display_command.split("\n")[0]!, Date.parse(task.started_at)))));
    // so few events end fewer tasks than are kept
    for (const { task_id, status } of tasks) if (HOW[status]) expect(work.tasks(since).find(({ id }) => id === task_id)?.state).toBe(HOW[status]);
    if (since > 0) return;
    const { row, tasks: listed, closes } = await atRest("grok", file);
    expect([row.status, row.background === true, listed.filter(({ state }) => state === "runs").length, closes]).toEqual([behind ? "working" : "done", behind, runs.length, runs.length > 0]);
  }), { numRuns: 120, examples: [
    [[{ after: 1, is: { kind: "starts", what: "bash", about: "make deploy" } }, { after: 2, is: { kind: "answers" } }], true, 0, false],
    [[{ after: 1, is: { kind: "starts", what: "monitor", about: "watch CI" } }, { after: 60, is: { kind: "told", text: "Watch finished", cuts: [8] } }], true, 3, false],
    [[{ after: 1, is: { kind: "starts", what: "monitor", about: "watch CI" } }, { after: 60, is: { kind: "told", text: "Watch finished", cuts: [8] } }], true, 3, true],
    // the first list that is read names it, where only a note stands before that, and where a person's word does
    [[{ after: 1, is: { kind: "starts", what: "bash", about: "make deploy" } }, { after: 60, far: true, is: { kind: "noted", text: '<hc from="t7 docs">The docs are written.</hc>' } }, { after: 1, is: { kind: "tidies" } }], true, 0, false],
    [[{ after: 1, is: { kind: "starts", what: "bash", about: "make deploy" } }, { after: 60, far: true, is: { kind: "asked", text: "And the docs?" } }, { after: 1, is: { kind: "tidies" } }], true, 0, false],
  ] });
});
