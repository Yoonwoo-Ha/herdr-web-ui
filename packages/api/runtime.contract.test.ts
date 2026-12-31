import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Entity, Event, Pane } from "../wire/v1.ts";
import { ask, type Refusal } from "./ask.ts";
import { core } from "./core.ts";
import { herdr as connect } from "./herdr.ts";
import { createNext } from "./index.ts";
import { List } from "./list.ts";
import { LIVE, type Live, startLab, until } from "./live.fixture.ts";

/** The list as a person sees it: names instead of the runtime's ids. */
function shown(entities: readonly Entity[]): unknown {
  const panes = new Map(entities.flatMap((entity) => entity.kind === "pane" ? [[entity.id, entity] as const] : []));
  return entities.flatMap((entity) => entity.kind !== "workspace" ? [] : [{
    name: entity.name,
    panes: entity.panes.map((id) => panes.get(id)!).map(({ agent, status, title, folder }) => ({ agent: agent?.name ?? null, status, title, folder })),
  }]);
}
const expected = (root: string, status: string) => [
  { name: "Shop", panes: [{ agent: "Claude Code", status, title: "Stop double payments", folder: join(root, "shop") }] },
  { name: "api", panes: [{ agent: null, status: "unknown", title: "api", folder: join(root, "api") }] },
];

/** Shows two made-up workspaces, `Shop` with an agent that waits, and answers what makes it go on working, and then end. */
async function furnish(live: Live): Promise<(state: "working" | "idle" | "unknown") => Promise<unknown>> {
  const { root, socket, runtime } = live;
  for (const folder of ["shop", "api"]) mkdirSync(join(root, folder));
  if (runtime.kind === "herdr") {
    const { root_pane: { pane_id } } = await ask(socket, "workspace.create", { cwd: join(root, "shop"), label: "Shop" }) as { root_pane: { pane_id: string } };
    // an agent has the terminal while it asks, and not the shell it was started from
    await ask(socket, "pane.send_text", { pane_id, text: "exec sleep 60\r" });
    await until(() => runtime.running(pane_id), ({ processes }) => processes[0]?.argv[0] === "sleep");
    // in front, for what herdr has in front is seen
    await ask(socket, "workspace.create", { cwd: join(root, "api"), focus: true });
    const report = (state: string) => ask(socket, "pane.report_agent", { pane_id, source: "test", agent: "claude", state });
    await ask(socket, "pane.rename", { pane_id, label: "Stop double payments" });
    await report("blocked");
    return report;
  }
  // a program that reports itself as agents do (OSC 7501), and works on once Enter is pressed
  const agent = `say() { printf '\\033]7501;state=%s:app=claude-code\\033\\\\' $1; }; printf '\\033]2;✳ Stop double payments\\033\\\\'; say blocked; read line; say working; read line; say idle; sleep 60`;
  const shop = await live.open(join(root, "shop"), ["sh", "-c", agent]);
  const api = await live.open(join(root, "api"), ["sleep", "60"]);
  await ask(socket, "terminal.label", { terminal: shop, labels: { "herdr.space": "1", "ovis.workspace": "Shop" } });
  await ask(socket, "terminal.label", { terminal: api, labels: { "herdr.space": "2" } });
  await until(() => runtime.read(), ({ panes }) => panes[0]?.status === "blocked");
  return () => runtime.type(shop, { key: "enter" });
}

describe("the list of a real runtime", () => {
  // herdr-core is there with OVIS_TEST_HC_BIN
  for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: shows it, tells a change, and keeps it when the runtime ends`, async () => {
    await using live = await start();
    const goOn = await furnish(live);
    const events: Event[] = [];
    const end = await new List(live.runtime, "test", 50).listen((event) => events.push(event));
    const [first] = events;
    if (first?.type !== "all") throw new Error("The first event tells everything");
    expect(shown(first.entities)).toEqual(expected(live.root, "blocked"));
    const { panes, marks } = await live.runtime.read(), { id } = panes.find(({ agent }) => agent)!;
    expect(marks.get(id)).toBe((await live.runtime.state(id))!.mark);

    await goOn("working");
    // herdr may tell a moment later than the screen
    const changes = () => events.flatMap((event) => event.type === "change" ? [event] : []);
    await until(() => changes().flatMap(({ gone }) => gone), (gone) => gone.some((id) => id.startsWith("question:")));
    await until(() => changes().flatMap(({ put }) => put).at(-1), (last) => last?.kind === "pane" && last.status === "working" && last.title === "Stop double payments");

    await live.kill();
    // what was asked just then may end without an answer; from then on there is nobody to ask
    const lost = await until(() => events.at(-1), (event) => event?.type === "change" && event.put[0]?.kind === "pc" && event.put[0].off === true);
    expect(lost).toMatchObject({ put: [{ kind: "pc", problem: expect.any(String), off: true, workspaces: [expect.any(String), expect.any(String)] }], gone: [] });
    end();
  }, 60_000);

  const [, own] = LIVE;
  it.skipIf(!own.here)("herdr-core: tells when all its programs ended at once, also to an Ovis that comes later, and nothing of one that ends by itself", async () => {
    await using live = await own.start();
    const lost = async (of = live.runtime) => (await of.read()).lost;
    await live.open(live.root, ["sleep", "60"]);
    await live.open(live.root, ["true"]);
    expect(await lost()).toBeUndefined();
    const begun = Date.now(), { holder } = await ask(live.socket, "server.status") as { holder: { pid: number } };
    process.kill(holder.pid, "SIGKILL");
    const at = await until(lost, (at) => at !== undefined);
    expect(at).toBeWithin(begun, Date.now() + 1);
    await live.open(live.root, ["sleep", "60"]);
    expect([await lost(), await lost(core(live.socket))]).toEqual([at, at]);
  });

  it.skipIf(!LIVE[0].here)("herdr: says which terminal it could not bring back, and why", async () => {
    await using live = await LIVE[0].start();
    for (const folder of ["shop", "worktree"]) {
      mkdirSync(join(live.root, folder));
      await ask(live.socket, "workspace.create", { cwd: join(live.root, folder) });
    }
    rmSync(join(live.root, "worktree"), { recursive: true });
    await live.startAnew!();
    const { panes } = await live.runtime.read();
    expect(panes.map(({ folder, unrestored }) => [folder.slice(live.root.length + 1).replace(" (deleted)", ""), unrestored])).toEqual([["shop", undefined], ["worktree", expect.stringMatching(/^Saved directory/)]]);
  }, 60_000);

  for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: says which workspaces are of one repository, on which branch, and what stands in front`, async () => {
    await using live = await start();
    const { root, runtime } = live, git = (...args: string[]) => Bun.spawnSync(["git", "-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
    git("init", "-q", "-b", "main", "shop");
    git("-C", "shop", "commit", "-q", "--allow-empty", "-m", "one");
    git("-C", "shop", "worktree", "add", "-q", "-b", "retry", "../retry");
    mkdirSync(join(root, "plain"));
    const panes: string[] = [];
    for (const folder of ["shop", "retry", "plain"]) panes.push(await live.open(join(root, folder), ["sleep", "60"]));
    if (runtime.kind === "herdr-core") for (const [i, terminal] of panes.entries()) await ask(live.socket, "terminal.label", { terminal, labels: { "herdr.space": String(i) } });
    const list = new List(runtime, "test");
    await list.refresh();
    const id = join(root, "shop/.git"), front = (i: number) => runtime.kind === "herdr" ? panes[i] : undefined;
    expect((list.all() as { entities: Entity[] }).entities.flatMap((entity) => entity.kind === "workspace" ? [[entity.repo, entity.branch, entity.front]] : [])).toEqual([
      [{ id, linked: false }, "main", front(0)], [{ id, linked: true }, "retry", front(1)], [undefined, undefined, front(2)],
    ]);
  }, 60_000);

  const [herdr] = LIVE;
  it.skipIf(!herdr!.here)("herdr: knows an agent by what runs in its pane, and not by herdr's word for that", async () => {
    await using live = await herdr!.start();
    const { root, runtime, socket } = live, as = (name: string, more = "sleep 60"): string => `exec -a ${name} ${more}`, claude = 'exec -a claude bash -c "sleep 60; true" --input-format stream-json';
    const panes: Record<string, readonly [command: string, called: string | null, agent: string | null]> = {
      own: [as("omo"), "pi", "OmO"], works: [as("omo", `bash -c '(${claude}); true'`), "claude", "OmO"], behind: [`(${as("omo")}); true`, "pi", "OmO"], untold: [as("omo"), null, "OmO"],
      // one that only runs it, one that works for a launcher of somebody's own, and one that is Claude
      runs: [as("pi", "bash -c '(exec -a omo sleep 60); true'"), "pi", "Pi"], fed: [as("team-runner", `bash -c '(${claude}); true'`), "claude", null], itself: [as("claude"), "claude", "Claude Code"], gentle: [as("team-runner"), "gentle-shell", "Pi"],
    };
    const ids = new Map<string, string>();
    for (const [name, [command, agent]] of Object.entries(panes)) {
      const pane_id = await live.open(root, ["bash", "-c", command]);
      ids.set(pane_id, name);
      if (agent) await ask(socket, "pane.report_agent", { pane_id, source: "test", agent, state: "idle" });
    }
    const wanted = Object.fromEntries(Object.entries(panes).map(([name, [, , agent]]) => [name, agent]));
    const agents = async (): Promise<unknown> => Object.fromEntries((await runtime.read()).panes.map(({ id, agent }) => [ids.get(id), agent?.name ?? null]));
    await until(agents, (found) => Bun.deepEquals(found, wanted));
    expect(await Promise.all([...ids].map(async ([id, name]) => [name, (await runtime.state(id))?.agent ?? null]))).toEqual(Object.entries({ own: "omo", works: "omo", behind: "omo", untold: "omo", runs: "pi", fed: null, itself: "claude", gentle: "pi" }));
  }, 60_000);

  it.skipIf(!own.here)("herdr-core: knows an agent that npm, bun or pip put there before it says anything of itself", async () => {
    await using live = await own.start();
    const { root, runtime } = live, ids = new Map<string, string>();
    for (const [name, runs, code] of [["codex", "node", "setInterval(() => {}, 1000)"], ["omp", "bun", "setInterval(() => {}, 1000)"], ["hermes", "python3", "import time; time.sleep(60)"], ["shop", "node", "setInterval(() => {}, 1000)"]] as const) {
      await Bun.write(join(root, name), code);
      ids.set(await live.open(root, [runs, join(root, name)]), name);
    }
    const agents = async (): Promise<unknown> => Object.fromEntries((await runtime.read()).panes.map(({ id, agent }) => [ids.get(id), agent?.id ?? null]));
    await until(agents, (found) => Bun.deepEquals(found, { codex: "codex", omp: "omp", hermes: "hermes", shop: null }));
  }, 60_000);

  it.skipIf(!herdr!.here)("herdr: tells what its plugins attach to a pane, as they change it and take it back", async () => {
    await using live = await herdr!.start();
    await furnish(live);
    const runtime = connect(live.socket, undefined, undefined, null, null, undefined, (_agent, tokens) => Object.values(tokens).map(String));
    const notes = async (): Promise<unknown> => (await runtime.read()).panes.map(({ notes }) => notes ?? null), pane_id = (await runtime.read()).panes.find(({ agent }) => agent)!.id;
    const comes = (wanted: string[] | null): Promise<unknown> => until(notes, (all) => JSON.stringify(all) === JSON.stringify([wanted, null]));
    const attach = (what: object): Promise<unknown> => ask(live.socket, "pane.report_metadata", { pane_id, source: "plugin:quota", ...what });
    await comes(null);
    await attach({ tokens: { quota: "5h 95% · Wk 67%" } });
    await comes(["5h 95% · Wk 67%"]);
    // the line that stands for the agent goes first, and only with what told of that agent
    await attach({ applies_to_source: "test", display_agent: "needs a login" });
    await comes(["needs a login", "5h 95% · Wk 67%"]);
    await attach({ tokens: { quota: null } });
    await comes(["needs a login"]);
  }, 60_000);

  it.skipIf(!herdr!.here)("herdr: tells how one agent is without a word of all others, also of one that has just gone to another workspace", async () => {
    await using live = await herdr!.start();
    await furnish(live);
    const { panes } = await live.runtime.read(), of = (there: boolean): string => panes.find(({ agent }) => Boolean(agent) === there)!.id;
    const asked: string[] = [], path = join(live.root, "between");
    let heard = (said: string): string => said;
    using _between = Bun.listen({ unix: path, socket: { data(socket, line) {
      const { method, params } = JSON.parse(line.toString()) as { method: string; params: object };
      asked.push(method);
      void ask(live.socket, method, params).then((result) => ({ result }), ({ message, kind }: Refusal) => ({ error: { message, code: kind } })).then((said) => socket.end(`${heard(JSON.stringify(said))}\n`));
    } } });
    const runtime = connect(path);
    await runtime.read();
    asked.length = 0;
    expect((await runtime.state(of(true)))?.status).toBe("blocked");
    // only a shell is there, so that its programs are looked at each time
    expect(asked).toEqual(["agent.get", "pane.process_info"]);
    expect(await runtime.state(of(false))).toBeNull();
    await ask(live.socket, "pane.move", { pane_id: of(true), destination: { type: "new_workspace" } });
    expect((await runtime.state(of(true)))?.status).toBe("blocked");
    // herdr gives ids again: another pane has the first one by now, and its agent is not the one that was asked for
    await runtime.read();
    const { agents: [moved] } = await ask(live.socket, "agent.list") as { agents: { pane_id: string; terminal_id: string }[] };
    heard = (said) => said.replaceAll(`"${moved!.pane_id}"`, JSON.stringify(of(true))).replaceAll(moved!.terminal_id, "another");
    expect(await runtime.state(of(true))).toBeNull();
  }, 60_000);

  it.skipIf(!herdr!.here)("herdr: says of which agent nothing is above what shows, as of one that takes the whole screen", async () => {
    await using live = await herdr!.start();
    const { root, runtime, socket } = live, pane_id = await live.open(root, ["sh", "-c", "seq 500; read line; printf '\\033[?1049h'; sleep 60"]);
    await ask(socket, "pane.report_agent", { pane_id, source: "test", agent: "codex", state: "idle" });
    const whole = async (): Promise<unknown> => (await runtime.read()).panes.find(({ id, agent }) => id === pane_id && agent)?.whole ?? false;
    expect(await until(whole, (whole) => !whole)).toBe(false);
    await runtime.type(pane_id, { key: "enter" });
    expect(await until(whole, Boolean)).toBe(true);
  }, 60_000);

  for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: work that somebody looked at is finished no more, for every reader`, async () => {
    await using live = await start();
    const goOn = await furnish(live), list = new List(live.runtime, "test"), other = new List(live.runtime, "test");
    const shop = async (from: List): Promise<Pane> => { await from.refresh(); return (from.all() as { entities: Entity[] }).entities.find((entity) => entity.kind === "pane" && entity.agent !== null) as Pane; };
    await shop(list);
    await goOn("working");
    await until(() => shop(list), ({ status }) => status === "working");
    await goOn("idle");
    const { id, since = null } = await until(() => shop(list), (pane) => pane.status === "done" && (name === "herdr" || pane.since !== undefined));
    await list.seen(id, 1);
    expect((await shop(list)).status).toBe("done");
    await list.seen(id, since);
    expect((await shop(list)).status).toBe("idle");
    // hc tells its other programs, herdr has no word for it
    expect((await shop(other)).status).toBe(name === "herdr" ? "done" : "idle");
  }, 60_000);

  it.skipIf(!herdr!.here)("herdr: the agent that its own window left in front finishes like any other", async () => {
    await using live = await herdr!.start();
    const goOn = await furnish(live), list = new List(live.runtime, "test");
    const shop = async (): Promise<Pane> => { await list.refresh(); return (list.all() as { entities: Entity[] }).entities.find((entity) => entity.kind === "pane" && entity.agent !== null) as Pane; };
    const { id } = await shop();
    await ask(live.socket, "pane.focus", { pane_id: id });
    await goOn("working");
    await until(shop, ({ status }) => status === "working");
    await goOn("idle");
    expect((await live.runtime.state(id))?.status).toBe("idle");
    const { since = null } = await until(shop, ({ status }) => status === "done");
    await list.seen(id, since);
    expect((await shop()).status).toBe("idle");
    // it does not finish once more by what herdr says of it at rest
    await goOn("unknown");
    await until(async () => (await live.runtime.state(id))?.status, (status) => status === "unknown");
    expect((await shop()).status).toBe("idle");
    await goOn("idle");
    await until(async () => (await live.runtime.state(id))?.status, (status) => status === "idle");
    expect((await shop()).status).toBe("idle");
  }, 60_000);

  for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: leaves nothing of a trial behind, not even a program that goes on without its terminal`, async () => {
    let root: string, pid: number;
    {
      await using live = await start();
      root = live.root;
      await live.open(root, ["sh", "-c", `nohup '${process.execPath}' -e 'await Bun.write("pid", String(process.pid)); await Bun.sleep(120_000)' >/dev/null 2>&1 & sleep 120`]);
      pid = Number(await until(() => Bun.file(join(root, "pid")).text()));
      await live.kill();
    }
    expect(existsSync(root)).toBe(false);
    await until(() => { try { return !process.kill(pid, 0); } catch { return true; } });
  }, 60_000);
});

it.skipIf(!LIVE[1].here)("herdr-core: on another machine that it reaches worktrees hang together, a file arrives whole, and an agent starts in a folder of its home, but not into what a start-up file runs", async () => {
  await using here = await LIVE[1].start();
  await using lab = await startLab(here);
  const { root, machine } = lab, shop = join(root, "shop"), next = createNext(core(here.socket, undefined, machine));
  const asked = async (path: string, body: string | Uint8Array<ArrayBuffer>): Promise<[status: number, said: string]> => { const answer = (await next.fetch(new Request(`http://pc${path}`, { method: "POST", body })))!; return [answer.status, await answer.text()]; };
  const post = async (path: string, body: string | Uint8Array<ArrayBuffer>): Promise<{ pane?: string; path?: string }> => { const [status, said] = await asked(path, body); expect([status, said]).toEqual([200, expect.any(String)]); return JSON.parse(said) as object; };
  const opens = (folder: string, start?: object): Promise<{ pane?: string }> => post("/v1/layout", JSON.stringify({ do: "new_workspace", folder, start }));
  try {
    for (const args of [["init", "-q", "-b", "main", shop], ["-C", shop, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one"], ["-C", shop, "worktree", "add", "-q", join(root, "shop-fix"), "-b", "fix/pay"]]) Bun.spawnSync(["git", ...args]);
    mkdirSync(join(root, ".local/bin"), { recursive: true });
    writeFileSync(join(root, ".local/bin/claude"), `#!/bin/sh\nprintf '%s\\n' "$PWD" "$0" "$@" > "$HOME/started"\n`, { mode: 0o755 });
    const { pane } = await opens("~/shop", { agent: "claude", permission: "plan" });
    expect(await until(() => readFileSync(join(root, "started"), "utf8"))).toBe(`${shop}\n${root}/.local/bin/claude\n--permission-mode\nplan\n`);
    await opens(join(root, "shop-fix"));
    const reader = (await next.fetch(new Request("http://pc/v1/events")))!.body!.getReader(), { entities } = JSON.parse(new TextDecoder().decode((await reader.read()).value).replace("data: ", "")) as { entities: Entity[] };
    await reader.cancel();
    expect(entities.flatMap((one) => one.kind === "workspace" ? [[one.name, one.branch, one.repo]] : [])).toEqual([["shop", "main", { id: join(shop, ".git"), linked: false }], ["shop-fix", "fix/pay", { id: join(shop, ".git"), linked: true }]]);
    // it takes 8 MiB of a file at once
    for (const size of [9, 9_000_000]) {
      const file = new Uint8Array(size).map((_, at) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a][at] ?? at % 251), { path } = await post(`/v1/panes/${pane}/files?name=shot.png`, file);
      expect([path!.startsWith(root), path!.endsWith(".png"), readFileSync(path!).equals(file)]).toEqual([true, true, true]);
    }
    if (process.platform !== "linux") return;
    writeFileSync(join(root, ".bashrc"), "echo ready; cat\n");
    expect(await asked("/v1/layout", JSON.stringify({ do: "new_workspace", folder: "~/shop", start: { agent: "claude" } }))).toEqual([409, expect.stringContaining("shows no prompt")]);
  } finally { await next.stop(); }
}, 60_000);
