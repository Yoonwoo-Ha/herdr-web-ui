// `bun scripts/bench/next-server.ts [--runs 10] [--out <file>]` measures what the server of the new screens (packages/api)
// spends on what happens most: the reading of the list each second, and a chat that is opened, looked at and goes on.
// The runtime is the real one of herdr 1 over a socket. Behind that stands a scripted herdr in a process of its own, so its
// work is not in the CPU time, and it counts what it is asked. Times are in microseconds, for one reading.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import * as z from "zod/mini";
import { ask } from "../../packages/api/ask.ts";
import { Chats } from "../../packages/api/chats.ts";
import { herdr } from "../../packages/api/herdr.ts";
import { List } from "../../packages/api/list.ts";
import { load1, readCommit, readMachine } from "./machine.ts";
import { summarize, type Summary } from "./stats.ts";

/** An empty PC, a usual day, and the most somebody runs at once. */
const PANES = [0, 12, 100] as const;
/** Megabytes of a conversation's record: a short one, and one of a long day. */
const RECORDS = [1, 64] as const;
/** So many readings make one sample, as a single one is shorter than the clock of the CPU time is fine. */
const BATCH = 20;
/** An agent at rest is looked at for some readings after its turn. Once so many in a row asked herdr only for its list, that is over for all of them. */
const QUIET = 20, SETTLE_MS = 60_000;
const FOLDER = "/shop";

const Request = z.object({ id: z.string(), method: z.string(), params: z.looseObject({ pane_id: z.optional(z.string()), target: z.optional(z.string()) }) });
const Setup = z.object({ panes: z.number(), changed: z.number(), shows: z.string() });
const Counted = z.object({ calls: z.number() });

/** The scripted herdr: `panes` agents at rest, of which `changed` tells how often the first one's state has changed. */
function serveHerdr(socket: string): void {
  let now: z.infer<typeof Setup> = { panes: 0, changed: 0, shows: "" }, calls = 0;
  const agent = (at: number) => ({ pane_id: `w:p${at}`, terminal_id: `term${at}`, agent: "claude", agent_status: "idle", state_change_seq: at === 0 ? now.changed : 0, agent_session: null });
  const pane = (at: number) => ({ ...agent(at), workspace_id: "w", tab_id: `w:t${at}`, label: null, title: null, terminal_title: at === 0 ? `Task ${now.changed}` : `Task of ${at}`, foreground_cwd: FOLDER, cwd: FOLDER, restore_error: null, scroll: { offset_from_bottom: 0, max_offset_from_bottom: 100, viewport_rows: 40 } });
  const answer = (method: string, params: z.infer<typeof Request>["params"]): unknown => {
    const at = Number(/\d+$/.exec(params.pane_id ?? params.target ?? "")?.[0] ?? 0), all = Array.from({ length: now.panes }, (_, at) => at);
    switch (method) {
      case "session.snapshot": return { snapshot: {
        version: "1.0.0", focused_pane_id: null,
        workspaces: now.panes ? [{ workspace_id: "w", label: "shop", active_tab_id: "w:t0", worktree: null }] : [],
        tabs: all.map((at) => ({ tab_id: `w:t${at}`, workspace_id: "w", label: String(at + 1) })),
        layouts: all.map((at) => ({ tab_id: `w:t${at}`, zoomed: false, focused_pane_id: `w:p${at}`, panes: [{ pane_id: `w:p${at}` }], splits: [] })),
        panes: all.map(pane), agents: all.map(agent),
      } };
      case "agent.get": return { agent: agent(at) };
      case "agent.list": return { agents: all.map(agent) };
      case "pane.get": return { pane: pane(at) };
      case "pane.process_info": return { process_info: { shell_pid: null, foreground_process_group_id: null, foreground_processes: [] } };
      case "pane.read": return { read: { text: now.shows } };
      default: throw new Error(`the scripted herdr knows no ${method}`);
    }
  };
  Bun.listen<{ text: string }>({ unix: socket, socket: {
    open(connection) { connection.data = { text: "" }; },
    data(connection, part) {
      connection.data.text += part.toString();
      const end = connection.data.text.indexOf("\n");
      if (end < 0) return;
      const { id, method, params } = Request.parse(JSON.parse(connection.data.text.slice(0, end)));
      let result: unknown;
      if (method === "bench.set") { now = Setup.parse(params); result = {}; }
      else if (method === "bench.count") { result = { calls }; calls = 0; }
      else { calls += 1; result = answer(method, params); }
      connection.end(`${JSON.stringify({ id, result })}\n`);
    },
  } });
  console.log("ready");
}

const count = async (socket: string): Promise<number> => Counted.parse(await ask(socket, "bench.count")).calls;

/** The list keeps what it knew where herdr does not answer, and that is no reading. */
async function refresh(list: List): Promise<void> {
  await list.refresh();
  if (list.isStale) throw new Error("herdr did not answer a reading of the list");
}

async function settle(list: List, socket: string): Promise<void> {
  const end = performance.now() + SETTLE_MS;
  for (let quiet = 0; quiet < QUIET;) {
    if (performance.now() > end) throw new Error(`the list still looks at its panes after ${SETTLE_MS} ms`);
    await count(socket);
    await refresh(list);
    quiet = await count(socket) === 1 ? quiet + 1 : 0;
  }
}

export interface Row { readonly path: string; readonly input: string; readonly wallUs: Summary; readonly cpuUs: Summary; /** Questions to herdr for one reading. */ readonly calls: number }

/** `act` in batches; `before` is outside of the time. */
async function measure(path: string, input: string, runs: number, socket: string, act: () => Promise<unknown>, { batch = BATCH, before }: { batch?: number; before?: () => Promise<void> } = {}): Promise<Row> {
  const wall: number[] = [], cpu: number[] = [];
  let calls = 0;
  for (let run = -1; run < runs; run++) {
    let took = 0, spent = 0, asked = 0;
    for (let n = 0; n < batch; n++) {
      await before?.();
      await count(socket);
      const cpuAt = process.cpuUsage(), at = performance.now();
      await act();
      took += performance.now() - at;
      const { user, system } = process.cpuUsage(cpuAt);
      spent += user + system;
      asked += await count(socket);
    }
    // the first batch warms up what is compiled while it runs
    if (run < 0) continue;
    wall.push((took * 1_000) / batch);
    cpu.push(spent / batch);
    calls += asked / batch;
  }
  return { path, input, wallUs: summarize(wall), cpuUs: summarize(cpu), calls: Math.round((calls / runs) * 100) / 100 };
}

const said = (at: number, text: string): string => `${JSON.stringify({ type: at % 2 ? "assistant" : "user", uuid: String(at), message: { content: [{ type: "text", text }] } })}\n`;

/** What the terminal of a conversation shows of its end: a person's words and the agent's by turns, `first` being the place of the first of them. */
function screenOf(first: number, texts: readonly string[]): string {
  const rule = "─".repeat(80);
  return [...texts.flatMap((text, n) => [`${(first + n) % 2 ? "●" : "❯"} ${text}`, ""]), rule, "❯ ", rule].join("\n");
}

/** A conversation of so many megabytes, with the last words in it. */
function record(megabytes: number): { text: string; last: string[]; next: number } {
  const lines: string[] = [], filler = "The door of the shop is looked at once more, and so is its lock. ".repeat(30);
  let size = 0, at = 0;
  for (; size < megabytes * 2 ** 20 || at % 2; at++) { const line = said(at, `Step ${at}. ${filler}`); lines.push(line); size += line.length; }
  const last = [`Look at window ${at}`, `Window ${at} is closed.`];
  for (const text of last) lines.push(said(at++, text));
  return { text: lines.join(""), last, next: at };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { runs: { type: "string", default: "10" }, out: { type: "string" } } });
  const runs = Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1) throw new Error(`--runs takes a positive whole number, not ${values.runs}`);
  const folder = mkdtempSync(join(tmpdir(), "next-bench-")), socket = join(folder, "herdr.sock"), projects = join(folder, "projects", FOLDER.replaceAll("/", "-"));
  process.env["CLAUDE_CONFIG_DIR"] = folder;
  mkdirSync(projects, { recursive: true });
  const child = Bun.spawn([process.execPath, import.meta.path, "--herdr", socket], { stdout: "pipe", stderr: "inherit" }), before = load1(), rows: Row[] = [];
  const set = async (setup: z.infer<typeof Setup>): Promise<void> => void await ask(socket, "bench.set", setup);
  const listOf = (chats: Chats, runtime: ReturnType<typeof herdr>): List => new List(runtime, "bench", 1_000, chats, undefined, undefined, null, undefined, undefined, () => false);
  try {
    const ready = await child.stdout.getReader().read();
    if (ready.done) throw new Error("the scripted herdr did not start");
    for (const panes of PANES) {
      let changed = 0;
      await set({ panes, changed, shows: "" });
      const runtime = herdr(socket), list = listOf(new Chats(runtime), runtime);
      await settle(list, socket);
      rows.push(await measure("list: nothing changed", `${panes} panes`, runs, socket, () => refresh(list)));
      if (panes) rows.push(await measure("list: one pane changed", `${panes} panes`, runs, socket, () => refresh(list), { before: () => set({ panes, changed: ++changed, shows: "" }) }));
    }
    for (const megabytes of RECORDS) {
      const file = join(projects, "talk.jsonl"), { text, last, next } = record(megabytes), input = `${megabytes} MB record`;
      writeFileSync(file, text);
      await set({ panes: 12, changed: 0, shows: screenOf(next - last.length, last) });
      const runtime = herdr(socket), chats = new Chats(runtime), list = listOf(chats, runtime);
      await settle(list, socket);
      const opened = await chats.read("w:p0");
      if (opened.from !== "record" || opened.entries.length === 0 || opened.after === null) throw new Error(`the chat of ${input} was not found by its terminal`);
      rows.push(await measure("chat: opened", input, runs, socket, () => chats.read("w:p0"), { batch: 5 }));
      rows.push(await measure("list: a chat is looked at, nothing changed", input, runs, socket, () => refresh(list)));
      const { conversation } = opened;
      if (conversation === null) throw new Error("a record without a name");
      let at = next, after = opened.after;
      rows.push(await measure("chat: goes on by one line", input, runs, socket, async () => {
        const more = await chats.read("w:p0", { conversation, after });
        if (more.fresh || more.entries.length !== 1 || more.after === null) throw new Error(`${more.entries.length} entries came for one line, fresh: ${more.fresh}`);
        after = more.after;
      }, { batch: 5, before: async () => {
        const words = `Window ${at} is closed too.`;
        appendFileSync(file, said(at++, words));
        last.push(words);
        const shown = last.slice(-6);
        await set({ panes: 12, changed: 0, shows: screenOf(at - shown.length, shown) });
      } }));
    }
  } finally {
    child.kill();
    await child.exited;
    rmSync(folder, { recursive: true, force: true });
  }
  const result = { schema: 1, commit: readCommit(), machine: readMachine(), load1: { before, after: load1() }, runs, rows };
  if (values.out) writeFileSync(values.out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`<<<NEXT_SERVER_BENCH\n${JSON.stringify(result)}\nNEXT_SERVER_BENCH>>>`);
  for (const { path, input, wallUs, cpuUs, calls } of rows) console.log(`${path.padEnd(44)} ${input.padEnd(14)} wall min ${wallUs.min} median ${wallUs.median} us, CPU min ${cpuUs.min} median ${cpuUs.median} us, ${calls} calls`);
}

if (import.meta.main) {
  if (process.argv[2] === "--herdr") serveHerdr(process.argv[3]!); else await main();
}
