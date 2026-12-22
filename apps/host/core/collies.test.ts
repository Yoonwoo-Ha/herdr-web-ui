import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import * as coreRuntime from "../herdr-core/runtime.ts";
import * as herdr from "../herdr/client.ts";
import { createServer } from "../index.ts";
import { collieFile } from "./collie-file.ts";
import { CollieBook, type Front, namingCollies } from "./collies.ts";
import * as launching from "./launched-agent.ts";
import { launchedAgent } from "./launched-agent.ts";

interface Tab { pane: string; terminal: string; workspace: string; pid: number | null; agent?: string }

let dir: string;
let file: string;
let tabs: Tab[];
let repos: Record<string, { repo_key: string; is_linked_worktree: boolean }>;
/** the runtime does not say what runs in front */
let silent: boolean;
/** what stands in front at the first reads, before the agent does */
let before: (Front | undefined)[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ovis-collies-"));
  file = join(dir, "collies.json");
  tabs = [];
  repos = {};
  silent = false;
  before = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const roster = (): SessionSnapshot => ({
  workspaces: ["w1", "w2", "w3"].map((id) => ({ workspace_id: id, ...(repos[id] && { worktree: repos[id] }) })),
  panes: tabs.map((tab) => ({ pane_id: tab.pane, terminal_id: tab.terminal, workspace_id: tab.workspace, agent: tab.pid === null ? null : tab.agent ?? "claude" })),
}) as unknown as SessionSnapshot;

const runtime = {
  roster: async () => roster(),
  front: async (pane: Pick<HerdrPane, "pane_id">): Promise<Front | undefined> => {
    if (before.length > 0) return before.shift();
    const pid = tabs.find((tab) => tab.pane === pane.pane_id)?.pid ?? null;
    return silent ? undefined : { pids: pid === null ? [] : [pid, pid + 1000], agent: pid, job: null };
  },
  gone: (pid: number) => !tabs.some((tab) => tab.pid === pid),
};
const bookOf = (stateDir: string | undefined, said: typeof runtime = runtime) => new CollieBook(collieFile(stateDir), { ...said, launched: (paneId) => launchedAgent(said, paneId, 4, 1) });
/** An Ovis server on this PC: another one from the same folder is what a restart starts. */
const server = () => bookOf(dir);

let made = 0;
/** as the route does it: the project is held until the agent has started, or has not */
const start = async (book: CollieBook, workspace: string, agent_started = true): Promise<void> => {
  const call = await book.call(workspace);
  made += 1;
  const pane = `p${made}`;
  tabs.push({ pane, terminal: `t${made}`, workspace, pid: agent_started ? 100 + made : null });
  if (agent_started) await call.started(pane);
  call.end();
};
const shown = async (book: CollieBook) => (await book.marked(roster())).collies;
const last = () => tabs.at(-1)!;

it("names the pane it called on every snapshot, a restarted server's too", async () => {
  const book = server();
  expect(await shown(book)).toEqual([]);
  await start(book, "w1");
  expect(await shown(book)).toEqual([last().pane]);
  expect(await shown(server())).toEqual([last().pane]);
});

it("ends with its agent, and with another one in its place, the same kind too", async () => {
  const book = server();
  await start(book, "w1");
  const tab = last();
  tab.pid = null;
  expect(await shown(book)).toEqual([]);
  tab.pid = 7;
  expect(await shown(book)).toEqual([]);
  expect(await shown(server())).toEqual([]);
});

it("follows its terminal to another pane, never a pane ID given out again", async () => {
  const book = server();
  await start(book, "w1");
  const tab = last();
  const before = tab.pane;
  tab.pane = "moved";
  tabs.push({ pane: before, terminal: "other", workspace: "w1", pid: tab.pid });
  expect(await shown(book)).toEqual(["moved"]);
});

it("stays the Collie as its first worktree gives the workspace a repository, and is that repository's", async () => {
  const book = server();
  await start(book, "w1");
  repos = { w1: { repo_key: "/r/.git", is_linked_worktree: false }, w2: { repo_key: "/r/.git", is_linked_worktree: true } };
  expect(await shown(book)).toEqual([last().pane]);
  await expect(start(book, "w2")).rejects.toMatchObject({ code: "collie_exists" });
});

it("refuses a second one while the project has one, on a server started again too, and takes another once it ended", async () => {
  const book = server();
  await start(book, "w1");
  const first = last();
  await expect(start(book, "w1")).rejects.toMatchObject({ code: "collie_exists" });
  await expect(start(server(), "w1")).rejects.toMatchObject({ code: "collie_exists" });
  expect(tabs).toHaveLength(1);
  await start(book, "w2");
  first.pid = null;
  await start(book, "w1");
  expect(await shown(book)).toEqual([tabs[1]!.pane, tabs[2]!.pane]);
  // the one suspended before is in front again: its project has a Collie by now
  first.pid = 101;
  expect((await shown(book))!.includes(first.pane)).toBe(false);
});

it("starts one agent for two devices that call at once", async () => {
  const book = server();
  const answers = await Promise.allSettled([start(book, "w1"), start(book, "w1")]);
  expect(answers.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
  expect(tabs).toHaveLength(1);
});

it("is one of each project where the first worktree appears in the middle of a call", async () => {
  const repo = { w1: { repo_key: "/r/.git", is_linked_worktree: false }, w2: { repo_key: "/r/.git", is_linked_worktree: true } };
  // the next read of the roster is the last one from before the worktree
  let read = (): SessionSnapshot => roster();
  const book = bookOf(undefined, { ...runtime, roster: async () => read() });
  await start(book, "w1");
  read = () => { const before = roster(); repos = repo; return before; };
  await expect(start(book, "w1")).rejects.toMatchObject({ code: "collie_exists" });
  expect(tabs).toHaveLength(1);

  // called in the repository while it had none, and in the worktree as that agent is still starting
  repos = {};
  tabs = [];
  const other = bookOf(undefined);
  const starting = await other.call("w1");
  repos = repo;
  await expect(start(other, "w2")).rejects.toMatchObject({ code: "collie_exists" });
  starting.end();
  await start(other, "w2");
  expect(tabs).toHaveLength(1);
});

it("keeps nothing of an agent that did not start, and leaves the project free", async () => {
  const book = server();
  await start(book, "w1", false);
  expect(await shown(book)).toEqual([]);
  await start(book, "w1");
  expect(await shown(book)).toEqual([last().pane]);
});

it("keeps no agent whose process it could not read, so another one in its terminal is never taken for it", async () => {
  const book = server();
  silent = true;
  await start(book, "w1");
  silent = false;
  last().pid = 7;
  expect(await shown(book)).toEqual([]);
  await start(book, "w1");
  expect(await shown(book)).toEqual([last().pane]);
});

it("waits for its agent to stand in front, and takes no helper of the shell's startup file for it", async () => {
  const book = server();
  before = [undefined, { pids: [900], agent: null, job: 900 }, { pids: [900, 901], agent: null, job: 901 }];
  await start(book, "w1");
  expect(before).toEqual([]);
  expect(await shown(book)).toEqual([last().pane]);
  expect(await shown(server())).toEqual([last().pane]);
});

it("takes the job of a launcher that names no agent once none came", async () => {
  const book = server();
  const launcher: Front = { pids: [20], agent: null, job: 20 };
  before = Array.from({ length: 5 }, () => launcher);
  await start(book, "w1");
  // four reads: the snapshot below is the fifth
  expect(before).toEqual([launcher]);
  expect(await shown(book)).toEqual([last().pane]);
});

it("leaves the Collie as it was while the runtime does not say what runs", async () => {
  const book = server();
  await start(book, "w1");
  silent = true;
  expect(await shown(book)).toEqual([last().pane]);
  await expect(start(book, "w1")).rejects.toMatchObject({ code: "collie_exists" });
  silent = false;
  last().pid = null;
  expect(await shown(book)).toEqual([]);
  silent = true;
  expect(await shown(book)).toEqual([]);
});

it("ends with its process where the runtime names none at all, as for a terminal a Codex just left", async () => {
  const book = server();
  await start(book, "w1");
  silent = true;
  last().pid = null;
  expect(await shown(book)).toEqual([]);
  await start(book, "w1");
  expect(tabs).toHaveLength(2);
});

it("shows one of a project whose other Collie was moved into it", async () => {
  const book = server();
  await start(book, "w1");
  await start(book, "w2");
  tabs[0]!.workspace = "w2";
  expect(await shown(book)).toEqual([tabs[1]!.pane]);
});

it("keeps the file a newer Ovis wrote, and a copy of one that cannot be read", async () => {
  const newer = JSON.stringify({ version: 2, collies: "another shape" });
  writeFileSync(file, newer);
  const book = server();
  await start(book, "w1");
  expect(await shown(book)).toEqual([last().pane]);
  expect(readFileSync(file, "utf8")).toBe(newer);

  writeFileSync(file, "{ not JSON");
  await start(server(), "w2");
  expect(readFileSync(`${file}.bad`, "utf8")).toBe("{ not JSON");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ version: 1, collies: [{ terminal: last().terminal, pid: last().pid }] });
});

it("keeps them in memory without a state folder", async () => {
  const book = new CollieBook(collieFile(undefined), { roster: async () => roster(), front: async () => ({ pids: [1], agent: 1, job: null }), launched: async (paneId) => ({ roster: roster(), pane: roster().panes.find(({ pane_id }) => pane_id === paneId)!, pid: 1 }), gone: () => false });
  await start(book, "w1");
  expect(await shown(book)).toEqual([last().pane]);
});

it("is not offered or called by the server of another machine of the core, whose processes nobody can read here", async () => {
  // no pane: a unit run has no herdr, and the server would ask for a listed one's status again and again, without a pause
  const listed = spyOn(herdr, "sessionSnapshot").mockResolvedValue({ ...roster(), protocol: 22, version: "test", layouts: [], agents: [], tabs: [] } as never);
  const machine = spyOn(coreRuntime, "hcMachine");
  // the agent of this call is never started, so there is none to wait for
  const launched = spyOn(launching, "launchedAgent").mockResolvedValue(null);
  /** what the server says it can do, and what a call of a Collie gets */
  const asked = async (served: ReturnType<typeof coreRuntime.hcMachine>) => {
    machine.mockReturnValue(served);
    const host = createServer({ port: 0, hostname: "127.0.0.1", stateDir: dir, token: "", machines: false, sidecar: false });
    const open = spyOn(host.context.services.core.agents, "open").mockResolvedValue({ pane_id: "p9", workspace_id: "w1", tab_id: "p9:t", agent_started: true } as never);
    const url = `http://127.0.0.1:${host.port}`;
    try {
      const { snapshot } = await (await fetch(`${url}/api/session`)).json() as { snapshot: SessionSnapshot };
      const call = await fetch(`${url}/api/tab/create`, { method: "POST", headers: { "content-type": "application/json", origin: url }, body: JSON.stringify({ workspace_id: "w1", agent: { kind: "claude" }, collie: true }) });
      const answer = await call.json() as { error?: { code: string } };
      return { collies: snapshot.collies, status: call.status, refused: answer.error?.code, started: open.mock.calls.length };
    } finally { await host.stop(); }
  };
  try {
    expect(await asked({ id: "lab-id", name: "lab" })).toEqual({ collies: undefined, status: 400, refused: "invalid_collie", started: 0 });
    expect(existsSync(file)).toBe(false);
    expect(await asked(null)).toEqual({ collies: [], status: 200, refused: undefined, started: 1 });
  } finally {
    machine.mockRestore();
    launched.mockRestore();
    listed.mockRestore();
  }
});

it("sends no roster of a runtime that was replaced while its Collies were looked for", async () => {
  let runtime = "old";
  const read = async () => ({ ...roster(), herdr_lifetime: runtime });
  const marked = async (snapshot: SessionSnapshot) => { runtime = "new"; return { ...snapshot, collies: [] }; };
  expect((await namingCollies({ marked }, read, () => runtime)()).herdr_lifetime).toBe("new");
});
