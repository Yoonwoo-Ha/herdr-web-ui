import { expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { panesIn } from "../wire/shape.ts";
import type { Change, Edge, Shape, Workspace } from "../wire/v1.ts";
import { ask } from "./ask.ts";
import { LIVE, until } from "./live.fixture.ts";
import { createNext } from "./index.ts";
import { Repos } from "./repos.ts";
import type { Runtime } from "./runtime.ts";
import { Turns } from "./turns.ts";
import { change as begin, type Tells } from "./work.ts";

/** The panes of a tab by the order they were made in: `a|(b/c)`, with the one that has all of the tab in capitals. */
function draw(shape: Shape, alone: string | null, made: readonly string[]): string {
  if ("pane" in shape) return "abcdefg"[made.indexOf(shape.pane)]![shape.pane === alone ? "toUpperCase" : "toLowerCase"]();
  const share = Math.round(shape.share * 100);
  return `(${draw(shape.first, alone, made)}${shape.split === "right" ? "|" : "/"}${share === 50 ? "" : share}${draw(shape.second, alone, made)})`;
}

// herdr-core is there with OVIS_TEST_HC_BIN
for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: opens tabs, splits, names, shares out and closes them, and the list shows each`, async () => {
  await using live = await start();
  const { runtime, root, socket } = live;
  const first = await live.open(root, ["sh"]);
  // hc has no workspaces of its own: a client makes one by labels, and a terminal without them is in no tab that takes another
  expect((await runtime.read()).tabs.map(({ fixed }) => fixed)).toEqual([runtime.kind === "herdr-core" ? true : undefined]);
  if (runtime.kind === "herdr-core") await ask(socket, "terminal.label", { terminal: first, labels: { "herdr.space": "1", "herdr.tab": "1", "ovis.workspace": "Shop" } });
  const made = [first];
  const shown = async () => {
    const { workspaces: [workspace], tabs, panes } = await runtime.read();
    const own = workspace!.tabs.map((id) => tabs.find((tab) => tab.id === id)!);
    expect(own.flatMap(({ shape }) => panesIn(shape)).sort()).toEqual([...workspace!.panes].sort());
    expect(workspace!.panes.every((id) => panes.some((pane) => pane.id === id))).toBe(true);
    return { workspace: workspace!.id, tabs: own, drawn: own.map((tab) => `${tab.name ?? ""}${draw(tab.shape, tab.alone, made)}`).join(" ") };
  };
  const change = async (wanted: Change): Promise<string> => {
    const pane = await runtime.change(wanted);
    if (pane) made.push(pane);
    return (await shown()).drawn;
  };

  expect(await change({ do: "split", pane: first, to: "right" })).toBe("(a|b)");
  expect((await runtime.read()).tabs.map(({ fixed }) => fixed)).toEqual([undefined]);
  // who else made the tab may have kept no layout of it
  if (runtime.kind === "herdr-core") await ask(socket, "doc.set", { name: "ovis-layout", value: { schema: 1, workspaces: [] }, version: (await ask(socket, "doc.get", { name: "ovis-layout" }) as { version: number }).version });
  expect(await change({ do: "split", pane: made[1]!, to: "down" })).toBe("(a|(b/c))");
  const { workspace, tabs: [tab] } = await shown();
  expect(await change({ do: "share", tab: tab!.id, path: [true], share: 0.3 })).toBe("(a|(b/30c))");
  expect(await change({ do: "share", tab: tab!.id, path: [], share: 0.6 })).toBe("(a|60(b/30c))");
  // the way to a split that is not there changes nothing, and says so
  expect(await runtime.change({ do: "share", tab: tab!.id, path: [false], share: 0.2 }).then(() => null, (error: Error) => error.message)).not.toBeNull();
  expect(await change({ do: "alone", pane: first, on: true })).toBe("(A|60(b/30c))");
  expect(await change({ do: "alone", pane: first, on: false })).toBe("(a|60(b/30c))");
  // its worktree is known by one of its terminals, which may be closed
  const tree = JSON.stringify({ repo_key: "/shop/.git", checkout_path: root, is_linked_worktree: true });
  if (runtime.kind === "herdr-core") await ask(socket, "terminal.label", { terminal: made[2], labels: { "ovis.worktree": tree } });
  expect(await change({ do: "new_tab", workspace })).toBe("(a|60(b/30c)) d");
  if (runtime.kind === "herdr-core") expect(await ask(socket, "terminal.get", { terminal: made[3] })).toMatchObject({ labels: { "ovis.worktree": tree, "ovis.workspace": "Shop" } });
  expect(await change({ do: "name_tab", tab: (await shown()).tabs[1]!.id, name: "Logs" })).toBe("(a|60(b/30c)) Logsd");
  expect((await runtime.read()).panes.map(({ folder }) => folder)).toEqual([root, root, root, root]);

  // a tab goes before another one, or behind them all
  const tabs = (await shown()).tabs.map(({ id }) => id);
  expect(await change({ do: "place_tab", tab: tabs[1]!, before: tabs[0]! })).toBe("Logsd (a|60(b/30c))");
  expect(await change({ do: "place_tab", tab: tabs[1]!, before: null })).toBe("(a|60(b/30c)) Logsd");
  expect(await runtime.change({ do: "place_tab", tab: tabs[1]!, before: "gone" }).then(() => null, (error: Error) => error.message)).not.toBeNull();
  // the workspace works where it did, whichever tab is its first now
  const elsewhere = await runtime.change({ do: "new_tab", workspace, folder: tmpdir() }), folder = async () => (await runtime.read()).workspaces[0]!.folder, before = await folder();
  const own = (await runtime.read()).tabs.find(({ shape }) => panesIn(shape).includes(elsewhere!))!.id;
  await runtime.change({ do: "place_tab", tab: own, before: tabs[0]! });
  expect([(await runtime.read()).workspaces[0]!.tabs[0], await folder()]).toEqual([own, before]);
  await runtime.change({ do: "close_tab", tab: own });
  await change({ do: "name_workspace", workspace, name: "Till" });
  expect((await runtime.read()).workspaces[0]!.name).toBe("Till");

  const given = async () => { const pane = (await runtime.read()).panes.find(({ id }) => id === first)!; expect(pane.named === true).toBe(pane.given === "Main"); return pane.given; };
  await change({ do: "name", pane: first, name: "Main" });
  expect(await given()).toBe("Main");
  await change({ do: "name", pane: first, name: "" });
  expect(await given()).not.toBe("Main");

  expect(await change({ do: "close", pane: made[1]! })).toBe("(a|60c) Logsd");
  await change({ do: "close_tab", tab: tab!.id });
  expect(await until(async () => (await shown()).drawn, (drawn) => !drawn.includes("a"))).toBe("Logsd");
  // herdr numbers the tabs without a name anew, which gives them none
  await change({ do: "new_tab", workspace });
  expect(await change({ do: "new_tab", workspace })).toBe("Logsd e f");
  expect(await change({ do: "close", pane: made[4]! })).toBe("Logsd f");
  expect(await runtime.change({ do: "split", pane: first, to: "down" }).catch((error: Error) => error.message)).toMatch(/pane not found|There is no pane/);
  // whoever may not change it any more, by the time its turn comes
  const access = new AbortController(), late = runtime.change({ do: "split", pane: made[3]!, to: "down" }, access.signal).then(() => "done", () => "refused");
  access.abort();
  expect([await late, (await shown()).drawn]).toEqual(["refused", "Logsd f"]);
  // a terminal of another machine this core reaches
  if (runtime.kind === "herdr-core") expect(await runtime.change({ do: "close", pane: "vps/t14" }).catch((error: Error) => error.message)).toBe("There is no pane vps/t14");
}, 60_000);

for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: panes change places, and one goes on beside another one, and in another workspace`, async () => {
  await using live = await start();
  const { runtime, root, socket } = live, made: string[] = [];
  const change = async (wanted: Change): Promise<void> => { const pane = await runtime.change(wanted); if (pane) made.push(pane); };
  const shown = async () => {
    const { workspaces, tabs } = await runtime.read();
    return workspaces.map((workspace) => `${workspace.name}: ${workspace.tabs.map((id) => tabs.find((tab) => tab.id === id)!).map((tab) => `${tab.name ?? ""}${draw(tab.shape, tab.alone, made)}`).join(" ")}`);
  };
  for (const folder of ["shop", "till"]) { mkdirSync(join(root, folder)); await change({ do: "new_workspace", folder: join(root, folder) }); }
  await change({ do: "split", pane: made[0]!, to: "right" });
  await change({ do: "split", pane: made[2]!, to: "down" });
  const inFront = async () => runtime.kind === "herdr" ? (await ask(socket, "session.snapshot") as { snapshot: { focused_pane_id: string } }).snapshot.focused_pane_id : null;
  if (runtime.kind === "herdr") await ask(socket, "pane.focus", { pane_id: made[1] });
  const front = await inFront();
  await change({ do: "swap", pane: made[3]!, with: made[0]! });
  expect(await shown()).toEqual(["shop: (d|(c/a))", "till: b"]);
  // who looks at herdr's own window stays where they are
  expect(await inFront()).toBe(front);
  if (runtime.kind === "herdr") expect((await runtime.read()).front).toBe(made[1]!);
  expect(await runtime.change({ do: "swap", pane: made[3]!, with: made[1]! }).then(() => null, (error: Error) => error.message)).not.toBeNull();

  // what runs in it goes on
  await runtime.type(made[1]!, { command: "X=41" });
  await change({ do: "name_tab", tab: (await runtime.read()).workspaces[1]!.tabs[0]!, name: "Logs" });
  await change({ do: "new_tab", workspace: (await runtime.read()).workspaces[1]!.id });
  await change({ do: "to_workspace", pane: made[1]!, workspace: (await runtime.read()).workspaces[0]!.id });
  expect(await shown()).toEqual(["shop: (d|(c/a)) Logsb", "till: e"]);
  await runtime.type(made[1]!, { command: "echo $((X+1))" });
  await until(() => runtime.history(made[1]!, 50), (text) => /^42$/m.test(text));
  // beside one that has all of its tab, and from such a tab, the others show again
  await change({ do: "alone", pane: made[3]!, on: true });
  if (runtime.kind === "herdr") await ask(socket, "pane.focus", { pane_id: made[4] });
  await change({ do: "bring", pane: made[1]!, beside: made[3]! });
  expect(await shown()).toEqual(["shop: ((d|b)|(c/a))", "till: e"]);
  if (runtime.kind === "herdr") expect(await inFront()).toBe(made[4]!);
  await change({ do: "alone", pane: made[0]!, on: true });
  if (runtime.kind === "herdr") await ask(socket, "pane.focus", { pane_id: runtime.own!(made[1]!) });
  await change({ do: "bring", pane: made[0]!, beside: made[4]! });
  if (runtime.kind === "herdr") expect(await inFront()).toBe(runtime.own!(made[1]!));
  expect(await shown()).toEqual(["shop: ((d|b)|c)", "till: (e|a)"]);
  await change({ do: "alone", pane: made[4]!, on: true });
  await change({ do: "to_workspace", pane: made[0]!, workspace: (await runtime.read()).workspaces[1]!.id });
  expect(await shown()).toEqual(["shop: ((d|b)|c)", "till: e a"]);
  const ids = (await runtime.read()).workspaces.map(({ id }) => id);
  await change({ do: "order_workspaces", workspaces: [ids[1]!, "gone"] });
  expect((await runtime.read()).workspaces.map(({ name }) => name)).toEqual(["till", "shop"]);
  await change({ do: "order_workspaces", workspaces: ids });
  // the last one of a workspace takes that along
  await change({ do: "bring", pane: made[0]!, beside: made[2]! });
  await change({ do: "bring", pane: made[4]!, beside: made[2]! });
  expect(await shown()).toEqual(["shop: ((d|b)|((c|e)|a))"]);
  if (runtime.kind !== "herdr") return;
  // somebody takes one elsewhere in herdr's own window, which knows it by another id from then on
  await change({ do: "new_workspace", folder: root });
  await ask(socket, "pane.move", { pane_id: runtime.own!(made[2]!), destination: { type: "new_tab", workspace_id: (await runtime.read()).workspaces[1]!.id }, focus: false });
  expect(await shown()).toEqual(["shop: ((d|b)|(e|a))", expect.stringMatching(/: f c$/)]);
  expect((await runtime.read()).panes.find(({ id }) => id === made[2])!.own).toBe(runtime.own!(made[2]!));
  await runtime.type(made[2]!, { command: "echo $((40+2))" });
  await until(() => runtime.history(made[2]!, 50), (text) => /^42$/m.test(text));
}, 60_000);

for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: a pane goes to every side of another one and into a tab of its own, alone or with its whole tab, and what runs in each goes on`, async () => {
  await using live = await start();
  const { runtime, root, socket } = live, made: string[] = [], isHerdr = runtime.kind === "herdr";
  const change = async (wanted: Change): Promise<void> => { const pane = await runtime.change(wanted); if (pane) made.push(pane); }, no = (wanted: Change): Promise<string | null> => runtime.change(wanted).then(() => null, (error: Error) => error.message);
  const shown = async (): Promise<string> => { const { workspaces, tabs } = await runtime.read(); return workspaces.map((one) => `${one.name}: ${one.tabs.map((id) => tabs.find((tab) => tab.id === id)!).map((tab) => `${tab.name ?? ""}${draw(tab.shape, tab.alone, made)}`).join(" ")}`).join(", "); };
  const tabOf = async (pane: string): Promise<string> => (await runtime.read()).tabs.find(({ shape }) => panesIn(shape).includes(pane))!.id, spaceOf = async (name: string): Promise<string> => (await runtime.read()).workspaces.find((one) => one.name === name)!.id;
  const [a, b, c, d, e] = [0, 1, 2, 3, 4].map((n) => (): string => made[n]!) as [() => string, () => string, () => string, () => string, () => string];
  const put = async (pane: string, side: Edge, beside: string, more: { all?: true; share?: number } = {}): Promise<string> => { await change({ do: "put", pane, beside, side, from: await tabOf(pane), in: await tabOf(beside), ...more }); return shown(); };
  const own = async (pane: string, workspace: string, before: string | null = null, more: { all?: true } = {}): Promise<string> => { await change({ do: "own_tab", pane, workspace: await spaceOf(workspace), before, from: await tabOf(pane), ...more }); return shown(); };
  const front = async (): Promise<string | null> => isHerdr ? runtime.told!((await ask(socket, "session.snapshot") as { snapshot: { focused_pane_id: string } }).snapshot.focused_pane_id) ?? null : null;
  for (const folder of ["shop", "till"]) { mkdirSync(join(root, folder)); await change({ do: "new_workspace", folder: join(root, folder) }); }
  await change({ do: "split", pane: a(), to: "right" });
  for (const [n, pane] of made.entries()) await runtime.type(pane, { command: `X=${n}0` });
  if (isHerdr) await ask(socket, "pane.focus", { pane_id: a() });
  const [stood, run] = [await front(), (await runtime.read()).panes.map(({ id, term }) => `${id} ${term}`).sort()];
  expect(await shown()).toBe("shop: (a|c), till: b");

  // within its tab
  for (const [side, drawn] of [["left", "(c|a)"], ["up", "(c/a)"], ["down", "(a/c)"], ["right", "(a|c)"], ["right", "(a|c)"]] as const) expect(await put(c(), side, a())).toBe(`shop: ${drawn}, till: b`);
  expect(await put(c(), "left", a(), { share: 0.3 })).toBe("shop: (c|30a), till: b");
  expect(await front()).toBe(stood);
  // and beside one that has all of its tab, from another workspace, whose last one takes that along
  await change({ do: "alone", pane: a(), on: true });
  expect(await put(b(), "up", a())).toBe("shop: (c|30(b/a))");
  expect((await runtime.read()).panes.map(({ id, term }) => `${id} ${term}`).sort()).toEqual(run);
  await change({ do: "new_workspace", folder: join(root, "till") });
  expect(await own(b(), "till")).toBe("shop: (c|30a), till: d b");
  expect(await own(c(), "shop", await tabOf(a()))).toBe("shop: c a, till: d b");
  await change({ do: "split", pane: d(), to: "down" });
  await change({ do: "share", tab: await tabOf(d()), path: [], share: 0.7 });
  await change({ do: "name_tab", tab: await tabOf(d()), name: "Logs" });
  // a whole tab, by any of its panes
  expect(await own(e(), "shop", await tabOf(a()), { all: true })).toBe("shop: c Logs(d/70e) a, till: b");
  expect(await own(d(), "shop", null, { all: true })).toBe("shop: c a Logs(d/70e), till: b");
  expect(await put(e(), "left", b(), { all: true })).toBe("shop: c a, till: ((d/70e)|b)");

  expect(await own(a(), "shop", await tabOf(a()))).toBe("shop: c a, till: ((d/70e)|b)");

  // what somebody else did since counts
  const from = await tabOf(c()), at = await tabOf(a());
  await own(a(), "till");
  expect(await no({ do: "put", pane: c(), beside: a(), side: "left", from, in: at })).toMatch(/moved it meanwhile/);
  expect(await no({ do: "own_tab", pane: a(), workspace: await spaceOf("shop"), before: null, from: at })).toMatch(/moved it meanwhile/);
  expect(await no({ do: "put", pane: d(), all: true, beside: e(), side: "left", from: await tabOf(d()), in: await tabOf(d()) })).toMatch(/in that tab already/);
  expect(await no({ do: "put", pane: "gone", beside: a(), side: "left", from, in: at })).not.toBeNull();
  expect(await shown()).toBe("shop: c, till: ((d/70e)|b) a");
  // two at once: whoever comes second is told, or finds it done
  const [tab, there] = [await tabOf(c()), await tabOf(b())], both = await Promise.all((["left", "down"] as const).map((side) => no({ do: "put", pane: c(), beside: b(), side, from: tab, in: there })));
  expect(both.filter((one) => one === null).length).toBeGreaterThan(0);
  expect((await runtime.read()).panes.map(({ id }) => id).sort()).toEqual([...made].sort());
  // each still has the program it had, with what was typed there
  for (const [n, pane] of made.slice(0, 3).entries()) {
    await runtime.type(pane, { command: "echo is $((X+1))" });
    await until(() => runtime.history(pane, 50), (text) => text.includes(`is ${n * 10 + 1}`));
  }
}, 60_000);

it.skipIf(!LIVE[0].here)("herdr 1: a repository's last pane that goes to another workspace leaves those of its worktrees open", async () => {
  await using live = await LIVE[0].start();
  const { runtime, root, socket } = live, shop = join(root, "shop");
  await Bun.write(join(root, "config/herdr/config.toml"), "[ui]\nconfirm_close = false\n");
  await ask(socket, "server.reload_config");
  for (const args of [["init", "-q", shop], ["-C", shop, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one"]]) Bun.spawnSync(["git", ...args]);
  const pane = await live.open(shop, ["sh"]), till = (await runtime.change({ do: "new_workspace", folder: root, name: "Till" }))!;
  await ask(socket, "worktree.create", { workspace_id: (await runtime.read()).workspaces[0]!.id, branch: "retry", path: join(root, "retry"), trust_repository: true });
  const before = await until(() => runtime.read(), ({ workspaces }) => workspaces.length === 3), tab = (id: string): string => before.tabs.find(({ shape }) => panesIn(shape).includes(id))!.id;
  await runtime.change({ do: "put", pane, beside: till, side: "left", from: tab(pane), in: tab(till) });
  const after = await runtime.read(), tree = before.workspaces.find(({ panes }) => !panes.includes(pane) && !panes.includes(till))!;
  expect(after.panes.map(({ id }) => id).sort()).toEqual(before.panes.map(({ id }) => id).sort());
  expect(after.tabs.find(({ shape }) => panesIn(shape).includes(till))!.shape).toMatchObject({ split: "right", first: { pane }, second: { pane: till } });
  expect(after.workspaces.map(({ id, panes }) => [id, panes])).toContainEqual([tree.id, tree.panes]);
}, 60_000);

it.skipIf(!LIVE[1].here)("herdr-core: a tab opens and a pane is divided where the folder is gone, in the nearest above it", async () => {
  await using live = await LIVE[1].start();
  const { runtime, root } = live, folder = join(root, "worktrees/gone");
  mkdirSync(folder, { recursive: true });
  const pane = (await runtime.change({ do: "new_workspace", folder, name: "Gone" }))!, { workspaces } = await runtime.read();
  rmSync(folder, { recursive: true });
  const workspace = workspaces.find(({ panes }) => panes.includes(pane))!.id;
  const made = [await runtime.change({ do: "new_tab", workspace }), await runtime.change({ do: "split", pane, to: "right" })];
  const { panes } = await runtime.read();
  // a shell whose folder is gone may name it still
  expect(made.map((id) => panes.find((one) => one.id === id)?.folder)).toEqual([join(root, "worktrees"), join(root, "worktrees")]);
});

for (const { name, here, start } of LIVE) it.skipIf(!here || process.getuid?.() === 0)(`${name}: says of a folder nobody may go into that it cannot be opened`, async () => {
  await using live = await start();
  const { runtime, root } = live, shut = join(root, "shut");
  mkdirSync(shut);
  await runtime.change({ do: "new_workspace", folder: root, name: "Shop" });
  const workspace = (await runtime.read()).workspaces.find((one) => one.name === "Shop")!.id;
  chmodSync(shut, 0o000);
  try {
    expect(await runtime.change({ do: "new_tab", workspace, folder: shut }).then(() => "opened", (error: Error) => error.message)).toMatch(/^This folder cannot be opened/);
  } finally { chmodSync(shut, 0o700); }
});

it.skipIf(!LIVE[1].here)("herdr-core: a pane does not take the terminals it started with it, and one that leaves nothing behind closes too", async () => {
  await using live = await LIVE[1].start();
  const { runtime, root, socket } = live, parent = await live.open(root, ["sh"]);
  const start = async (how: object) => (await ask(socket, "terminal.run", { cwd: root, argv: ["sh"], parent, ...how }) as { address: string }).address;
  const child = await start({ rm: true });
  const other = await start({ outlive_parent: true });
  // whoever reads the list hears who started the two
  expect(new Map((await runtime.read()).panes.map((pane) => [pane.id, pane.parent]))).toEqual(new Map([[parent, undefined], [child, parent], [other, parent]]));
  expect(await runtime.change({ do: "close", pane: parent }).catch((error: Error) => error.message)).toMatch(/Close those first/);
  expect((await runtime.read()).panes.length).toBe(3);
  await runtime.change({ do: "close", pane: child });
  await runtime.change({ do: "close", pane: parent });
  expect((await runtime.read()).panes.length).toBe(1);
}, 60_000);

it.skipIf(!LIVE[0].here)("herdr 1: the last pane of a repository does not take the workspaces of its worktrees with it", async () => {
  await using live = await LIVE[0].start();
  const { runtime, root, socket } = live, shop = join(root, "shop");
  // set to ask nothing, herdr would close them all
  await Bun.write(join(root, "config/herdr/config.toml"), "[ui]\nconfirm_close = false\n");
  await ask(socket, "server.reload_config");
  for (const args of [["init", "-q", shop], ["-C", shop, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one"]]) Bun.spawnSync(["git", ...args]);
  const pane = await live.open(shop, ["sh"]), id = (await runtime.read()).workspaces[0]!.id;
  await ask(socket, "worktree.create", { workspace_id: id, branch: "retry", path: join(root, "retry"), trust_repository: true });
  const { workspaces } = await until(() => runtime.read(), ({ workspaces }) => workspaces.length === 2);
  for (const closes of [{ do: "close", pane }, { do: "close_tab", tab: workspaces[0]!.tabs[0]! }, { do: "close_workspace", workspace: id }] as const) expect(await runtime.change(closes).catch((error: Error) => error.message)).toMatch(/worktrees/);
  expect((await runtime.read()).workspaces.length).toBe(2);
  // one of them alone may close, and then the repository's own
  await runtime.change({ do: "close", pane: workspaces[1]!.panes[0]! });
  await runtime.change({ do: "close", pane });
  expect((await runtime.read()).workspaces).toEqual([]);
}, 60_000);

for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: opens a workspace in a folder, starts an agent in it, and closes all of it`, async () => {
  await using live = await start();
  const { runtime, root } = live, claude = agentOf("claude")!, own = { ...claude }, stays = new AbortController().signal;
  const shop = join(root, "shop");
  mkdirSync(shop);
  // what a shell works out itself was typed as a command, and nothing around it
  Object.assign(claude, { start: ({ resume }: { resume?: string }) => ["expr", "40", "+", resume ?? "0"], permissions: { more: ["100", "+"] } });
  try {
    const pane = (await begin(runtime, { do: "new_workspace", folder: shop, name: "Till", start: { agent: "claude", resume: "2" } }, new Turns(), stays))!;
    await until(() => runtime.history(pane, 50), (text) => /^42$/m.test(text));
    const { workspaces, panes } = await runtime.read(), made = workspaces.find((workspace) => workspace.panes.includes(pane))!;
    expect([made.name, made.folder, panes.find(({ id }) => id === pane)?.folder]).toEqual(["Till", shop, shop]);
    const beside = (await begin(runtime, { do: "new_tab", workspace: made.id, name: "Counter", start: { agent: "claude", permission: "more" } }, new Turns(), stays))!;
    await until(() => runtime.history(beside, 50), (text) => /^140$/m.test(text));
    expect((await runtime.read()).tabs.map(({ name }) => name)).toContain("Counter");
    // the file that makes one ask may lie in a folder with a space
    const asks = (await begin(runtime, { do: "new_tab", workspace: made.id, start: { agent: "claude" } }, new Turns(), stays, () => ["(", "it's here", ":", ".*", ")", "+"]))!;
    await until(() => runtime.history(asks, 50), (text) => /^49$/m.test(text));
    // the first message comes as it was written, whatever a shell would read in it, and only to a new conversation
    const place = join(root, "it's first"), went: string[] = [], tells: Tells = { place, went: (_, how) => { went.push(how); } }, text = `-it's "here" $HOME \`ls\` !! 한글\n  second; line \\ *`;
    Object.assign(claude, { start: () => ["expr"], first: [] });
    const first = { request: crypto.randomUUID(), text }, fresh = (await begin(runtime, { do: "new_tab", workspace: made.id, start: { agent: "claude", first } }, new Turns(), stays, undefined, tells))!;
    await until(() => runtime.history(fresh, 50), (shown) => shown.includes(` ${text}`));
    expect([went, statSync(join(place, first.request)).mode & 0o777]).toEqual([["told"], 0o600]);
    const again = await begin(runtime, { do: "new_tab", workspace: made.id, start: { agent: "claude", resume: "2", first: { ...first, request: crypto.randomUUID() } } }, new Turns(), stays, undefined, tells);
    expect(went).toEqual(["told", "refused"]);
    Object.assign(claude, { start: ({ resume }: { resume?: string }) => ["expr", "40", "+", resume ?? "0"] });

    const said = (wanted: Parameters<typeof begin>[1]) => begin(runtime, wanted, new Turns(), stays).then(() => null, (error: Error) => error.message);
    expect(await said({ do: "new_workspace", folder: join(root, "nowhere") })).toContain("There is no folder");
    expect(await said({ do: "new_tab", workspace: made.id, start: { agent: "nobody" } })).toBe("Nobody knows how to start nobody");
    expect(await said({ do: "new_tab", workspace: made.id, start: { agent: "claude", permission: "toString" } })).toContain("cannot be started with toString");
    expect((await runtime.read()).workspaces.find(({ id }) => id === made.id)!.panes).toEqual([pane, beside, asks, fresh, again!]);
    // one that lost its access meanwhile starts nothing any more
    const over = new AbortController(), losing: Runtime = { ...runtime, type: (...typed) => { over.abort(new Error("no access")); return runtime.type(...typed); } };
    expect(await begin(losing, { do: "new_tab", workspace: made.id, start: { agent: "claude" } }, new Turns(), over.signal).catch((error: Error) => error.message)).toMatch(/nothing was started.*no access/);
    const { workspaces: [now] } = await runtime.read(), lost = now!.panes.at(-1)!;
    await Bun.sleep(300);
    expect(await runtime.history(lost, 50)).not.toMatch(/40/);
    // what a start-up file runs would take the command
    if (process.platform === "linux") {
      await Bun.write(join(root, ".bashrc"), "echo ready; cat\n");
      const held: Runtime = { ...runtime, change: () => live.open(shop, ["bash"]) };
      expect(await begin(held, { do: "new_tab", workspace: made.id, start: { agent: "claude" } }, new Turns(), stays).catch((error: Error) => error.message)).toMatch(/shows no prompt/);
    }

    await begin(runtime, { do: "close_workspace", workspace: made.id }, new Turns(), stays);
    await until(async () => (await runtime.read()).workspaces.every(({ id }) => id !== made.id));
  } finally { Object.assign(claude, own); }
}, 60_000);

for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: makes a worktree with an agent in it, finds it again, and deletes it only as it was asked to`, async () => {
  await using live = await start();
  const { runtime, root } = live, claude = agentOf("claude")!, own = { ...claude }, stays = new AbortController().signal, home = process.env["HOME"], shop = join(root, "shop"), repos = new Repos();
  const git = (...args: string[]): string => Bun.spawnSync(["git", "-C", shop, "-c", "user.name=t", "-c", "user.email=t@t", ...args]).stdout.toString();
  const act = (wanted: Change) => begin(runtime, wanted, new Turns(), stays), said = (wanted: Change) => act(wanted).then(() => "done", (error: Error) => error.message);
  const spaces = async () => repos.place((await runtime.read()).workspaces), of = async (pane: string) => (await spaces()).find(({ panes }) => panes.includes(pane));
  mkdirSync(shop);
  git("init", "-q", "-b", "main");
  // the folder new checkouts go to is the person's, whose this one is for now
  process.env["HOME"] = root;
  Object.assign(claude, { start: () => ["expr", "40", "+", "2"] });
  try {
    const main = (await act({ do: "new_workspace", folder: shop }))!, workspace = (await of(main))!.id, fix = { do: "new_worktree", workspace, branch: "fix/pay" } as const;
    expect((await of(main))!.worktrees).toBe("starts");
    expect(await said(fix)).toMatch(/invalid reference: HEAD/);
    git("commit", "-q", "--allow-empty", "-m", "one");
    git("branch", "there");
    expect(await said({ ...fix, branch: "a b" })).toMatch(/not a valid branch name/);
    expect(await said({ ...fix, base: "nowhere" })).toMatch(/invalid reference: nowhere/);

    const folder = join(root, ".herdr/worktrees/shop/fix-pay"), pane = (await act({ ...fix, name: "Pay", start: { agent: "claude" } }))!;
    await until(() => runtime.history(pane, 50), (text) => /^42$/m.test(text));
    expect(await of(pane)).toMatchObject({ name: "Pay", folder, branch: "fix/pay", repo: { id: join(shop, ".git"), linked: true }, worktrees: "deletes" });
    // it stands under the one it was made from
    expect((await of(main))!.repo).toMatchObject({ linked: false, told: true });
    // one that is there is checked out as it is
    const there = (await act({ do: "new_worktree", workspace, branch: "there", base: "nowhere" }))!, ids = await Promise.all([pane, there].map(async (one) => (await of(one))!.id));
    expect((await runtime.worktrees!(workspace)).map(({ path, branch, open }) => [path, branch, open])).toEqual([[shop, "main", workspace], [folder, "fix/pay", ids[0]], [join(root, ".herdr/worktrees/shop/there"), "there", ids[1]]]);

    // of a name with no plain letter in it herdr makes none for a folder, and has the same one for all of them
    const names = ["로그인", "결제", ...runtime.kind === "herdr-core" ? [] : ["fix-pay", "주문"]], panes = [], gone = join(root, ".herdr/worktrees/shop/주문");
    // git keeps a checkout in mind whose folder somebody deleted by hand
    git("worktree", "add", "-q", "-b", "gone", gone);
    rmSync(gone, { recursive: true });
    for (const branch of names) panes.push((await act({ do: "new_worktree", workspace, branch }))!);
    const others = await Promise.all(panes.map(of));
    expect(others.map((one) => one?.branch)).toEqual(names);
    expect(others.slice(1).map((one) => basename(one!.folder!))).toEqual(["결제", "fix-pay-2", "주문-2"].slice(0, names.length - 1));
    for (const one of others) await act({ do: "delete_worktree", workspace: one!.id, folder: one!.folder! });
    git("worktree", "prune");
    // as the form proposes them, in the language of the first message
    for (const branch of ["worktree/로그인-오류-41ab", "worktree/ログインを直して-52cd", "worktree/修复登录-63ef"]) {
      const one = (await of((await act({ do: "new_worktree", workspace, branch }))!))!;
      expect(one.branch).toBe(branch);
      await act({ do: "delete_worktree", workspace: one.id, folder: one.folder! });
    }

    expect(await act({ do: "open_worktree", workspace, path: folder })).toBe(pane);
    await act({ do: "close_workspace", workspace: ids[0]! });
    expect(existsSync(folder)).toBe(true);
    const again = (await act({ do: "open_worktree", workspace, path: folder }))!, opened = (await of(again))!;
    expect(opened).toMatchObject({ folder, worktrees: "deletes", checkout: folder });
    expect(await said({ do: "open_worktree", workspace, path: root })).not.toBe("done");

    const remove = { do: "delete_worktree", workspace: opened.id, folder } as const;
    writeFileSync(join(folder, "notes.md"), "kept nowhere else");
    expect(await said(remove)).toMatch(/contains modified or untracked files/);
    // somebody was shown another one, or the main checkout
    for (const other of [{ folder: join(root, ".herdr/worktrees/shop/there") }, { workspace, folder: shop }]) expect(await said({ ...remove, ...other, force: true })).toMatch(/not on a worktree|not a linked worktree/);
    if (runtime.kind === "herdr-core") {
      const beside = (await act({ do: "new_workspace", folder, name: "Beside" }))!;
      expect(await said({ ...remove, force: true })).toMatch(/also open in Beside/);
      await act({ do: "close_workspace", workspace: (await of(beside))!.id });
      git("worktree", "add", "-q", join(folder, "inner"));
      expect(await said({ ...remove, force: true })).toMatch(/Another worktree is inside it/);
      git("worktree", "remove", join(folder, "inner"));
      git("worktree", "lock", folder);
      expect(await said({ ...remove, force: true })).toMatch(/locked/);
      git("worktree", "unlock", folder);
      // what is committed in a repository inside is only there, and git tells of no change
      const inner = await act({ do: "open_worktree", workspace, path: join(root, ".herdr/worktrees/shop/there") }), deeper = join(root, ".herdr/worktrees/shop/there");
      for (const [at, ...args] of [["module", "init", "-q"], ["module", "commit", "-q", "--allow-empty", "-m", "only here"], ["", "add", "module"], ["", "commit", "-q", "-m", "with a module"]] as const) {
        mkdirSync(join(deeper, "module"), { recursive: true });
        Bun.spawnSync(["git", "-C", join(deeper, at), "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
      }
      expect(await said({ ...remove, workspace: (await of(inner!))!.id, folder: deeper })).toMatch(/submodules/);
      expect(existsSync(join(deeper, "module/.git"))).toBe(true);
    }
    expect([existsSync(join(folder, "notes.md")), (await of(again))?.id]).toEqual([true, opened.id]);
    expect(await said({ ...remove, force: true })).toBe("done");
    await until(async () => await of(again) === undefined);
    expect([existsSync(folder), git("branch", "--list", "fix/pay").trim(), (await spaces()).map(({ id }) => id).sort()]).toEqual([false, "fix/pay", [workspace, ids[1]!].sort()]);
  } finally {
    Object.assign(claude, own);
    if (home === undefined) delete process.env["HOME"]; else process.env["HOME"] = home;
  }
}, 60_000);

for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: makes and opens a worktree of a repository inside the folder of a workspace that is in none`, async () => {
  await using live = await start();
  const { runtime, root } = live, stays = new AbortController().signal, home = process.env["HOME"], daily = join(root, "daily"), repository = join(daily, "app"), repos = new Repos();
  const git = (...args: string[]): void => void Bun.spawnSync(["git", "-C", repository, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
  const act = (wanted: Change) => begin(runtime, wanted, new Turns(), stays), of = async (pane: string) => (await repos.place((await runtime.read()).workspaces)).find(({ panes }) => panes.includes(pane))!;
  mkdirSync(repository, { recursive: true });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "one");
  process.env["HOME"] = root;
  try {
    const main = (await act({ do: "new_workspace", folder: daily }))!, { id: workspace, worktrees } = await of(main), folder = join(root, ".herdr/worktrees/app/fix-pay");
    expect(worktrees).toBe("inside");
    const pane = (await act({ do: "new_worktree", workspace, repository, branch: "fix/pay" }))!, made = await of(pane);
    expect(made).toMatchObject({ folder, branch: "fix/pay", repo: { id: join(repository, ".git"), linked: true }, worktrees: "deletes" });
    // the workspace it was made from is still in no repository
    expect(await of(main)).toMatchObject({ id: workspace, folder: daily, repo: undefined, worktrees: "inside" });
    // herdr opens a workspace on the main checkout with it, and has the new one stand under that
    const own = (await repos.place((await runtime.read()).workspaces)).find((one) => one.folder === repository)?.id;
    expect(own !== undefined).toBe(runtime.kind === "herdr");
    expect((await runtime.worktrees!(workspace, repository)).map(({ path, branch, open }) => [path, branch, open])).toEqual([[repository, "main", own], [folder, "fix/pay", made.id]]);
    await act({ do: "close_workspace", workspace: made.id });
    const again = await of((await act({ do: "open_worktree", workspace, repository, path: folder }))!);
    expect(again).toMatchObject({ folder, worktrees: "deletes" });
    // the main checkout is opened as a workspace of its own
    expect(await of((await act({ do: "open_worktree", workspace, repository, path: repository }))!)).toMatchObject({ folder: repository, worktrees: "starts" });
    expect(await of(main)).toMatchObject({ id: workspace, folder: daily, worktrees: "inside" });
  } finally { if (home === undefined) delete process.env["HOME"]; else process.env["HOME"] = home; }
}, 60_000);

for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: deletes no worktree under an agent that was moved to another workspace, also where it is told to, and says who is there`, async () => {
  await using live = await start();
  const { runtime, root, socket } = live, stays = new AbortController().signal, home = process.env["HOME"], shop = join(root, "shop");
  const git = (...args: string[]): void => void Bun.spawnSync(["git", "-C", shop, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
  const act = (wanted: Change) => begin(runtime, wanted, new Turns(), stays), said = (wanted: Change) => act(wanted).then(() => "done", (error: Error) => error.message);
  const of = async (pane: string) => (await runtime.read()).workspaces.find(({ panes }) => panes.includes(pane))!;
  mkdirSync(shop);
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "one");
  process.env["HOME"] = root;
  try {
    const main = (await act({ do: "new_workspace", folder: shop }))!, till = (await act({ do: "new_workspace", folder: root, name: "Till" }))!;
    const pane = (await act({ do: "new_worktree", workspace: (await of(main)).id, branch: "fix/pay" }))!, tree = await of(pane), folder = join(root, ".herdr/worktrees/shop/fix-pay");
    await runtime.type(pane, { command: `while [ ! -e ${join(root, "stop")} ]; do date > at-work; sleep 0.1; done; echo > ${join(root, "stopped")}` });
    await until(() => existsSync(join(folder, "at-work")));
    writeFileSync(join(folder, "notes.md"), "kept nowhere else");
    // the worktree's workspace stays, with a shell of its own
    await act({ do: "new_tab", workspace: tree.id });
    await act({ do: "name", pane, name: "Backup" });
    await act({ do: "to_workspace", pane, workspace: (await of(till)).id });
    if (runtime.kind === "herdr") await ask(socket, "pane.report_agent", { pane_id: runtime.own!(pane), source: "test", agent: "claude", state: "working" });
    const remove = { do: "delete_worktree", workspace: tree.id, folder } as const;
    expect(await said({ ...remove, force: true })).toMatch(runtime.kind === "herdr" ? /also open in Till \(Backup\)\. Close that first$/ : /also open in Till\b/);
    // herdr-core looks at the changes first
    expect(await said(remove)).toMatch(runtime.kind === "herdr" ? /also open in Till/ : /contains modified or untracked files/);
    rmSync(join(folder, "at-work"));
    await until(() => existsSync(join(folder, "at-work")));
    expect(existsSync(join(folder, "notes.md"))).toBe(true);
    // a shell that waits there for a program which is elsewhere
    const waits = (await act({ do: "new_tab", workspace: tree.id }))!;
    await runtime.type(waits, { command: `(cd / && echo > ${join(root, "elsewhere")} && exec sleep 600)` });
    await until(() => existsSync(join(root, "elsewhere")));
    await act({ do: "to_workspace", pane: waits, workspace: (await of(till)).id });
    // what it wrote last is there before anything is taken away
    writeFileSync(join(root, "stop"), "");
    await until(() => existsSync(join(root, "stopped")));
    await act({ do: "close", pane });
    await until(async () => !(await runtime.read()).panes.some(({ id }) => id === pane));
    if (runtime.kind === "herdr") await until(async () => (await runtime.read()).panes.find(({ id }) => id === waits)?.folder === "/");
    expect(await said({ ...remove, force: true })).toMatch(/also open in Till\. Close that first$/);
    expect(existsSync(join(folder, "notes.md"))).toBe(true);
    // with nothing changed in it somebody is there all the same
    rmSync(join(folder, "at-work"), { force: true });
    rmSync(join(folder, "notes.md"));
    expect(Bun.spawnSync(["git", "-C", folder, "status", "--porcelain"]).stdout.toString()).toBe("");
    expect(await said(remove)).toMatch(/also open in Till\. Close that first$/);
    expect(existsSync(folder)).toBe(true);
    // once all have gone the folder may
    await act({ do: "close", pane: waits });
    await until(async () => await said(remove) === "done");
    expect(existsSync(folder)).toBe(false);
  } finally {
    if (home === undefined) delete process.env["HOME"]; else process.env["HOME"] = home;
  }
}, 60_000);

it.skipIf(!LIVE[1].here)("herdr-core: the web adds a labeled tab to the app's workspace and leaves both documents alone (#8502)", async () => {
  await using live = await LIVE[1].start();
  const { runtime, root, socket } = live, first = await live.open(root, ["sh"]);
  const doc = async (name: string) => await ask(socket, "doc.get", { name }) as { version: number; value: unknown };
  const app = { spaces: [{ id: "home", name: "Home", tabs: [{ id: "one", name: "First", root: { type: "block", content: { terminal: first } } }] }] };
  await ask(socket, "doc.set", { name: "herdr-app", value: app, version: (await doc("herdr-app")).version });
  const documents = () => Promise.all(["herdr-app", "ovis-layout"].map(doc));
  const before = await documents(), next = createNext(runtime);
  const change = async (body: Change) => (await next.fetch(new Request("http://pc/v1/layout", { method: "POST", body: JSON.stringify(body) })))!;
  try {
    const response = await change({ do: "new_tab", workspace: "home", name: "Logs" });
    expect(response.status).toBe(200);
    const { pane } = await response.json() as { pane: string };
    expect((await change({ do: "split", pane: first, to: "right" })).status).toBe(409);
    const shown = await runtime.read();
    expect(shown.workspaces.map(({ id, panes }) => [id, panes])).toEqual([["home", [first, pane]]]);
    expect(shown.tabs.map(({ name }) => name)).toEqual(["First", "Logs"]);
    expect(await documents()).toEqual(before);
  } finally { await next.stop(); }
}, 30_000);

it.skipIf(!LIVE[1].here)("herdr-core: a workspace that was opened in one folder goes with its shell to another project, and so does its next tab (#9025)", async () => {
  await using live = await LIVE[1].start();
  const { runtime, root } = live, [daily, horcrux] = ["daily", "horcrux"].map((name) => join(root, name)) as [string, string];
  for (const folder of [daily, join(horcrux, "src")]) mkdirSync(folder, { recursive: true });
  expect(Bun.spawnSync(["git", "-C", horcrux, "init", "-q", "-b", "trunk"]).exitCode).toBe(0);
  const shown = async () => { const { workspaces } = await runtime.read(), [{ name, folder, branch }] = await new Repos().place(workspaces) as [Workspace]; return [name, folder, branch]; };
  const first = (await runtime.change({ do: "new_workspace", folder: daily }))!, [{ id: workspace }] = (await runtime.read()).workspaces as [Workspace];
  expect(await shown()).toEqual(["daily", daily, undefined]);
  await runtime.type(first, { command: "cd ../horcrux/src" });
  await until(shown, ([name]) => name === "horcrux");
  expect(await shown()).toEqual(["horcrux", horcrux, "trunk"]);
  const second = (await runtime.change({ do: "new_tab", workspace }))!;
  expect((await runtime.read()).panes.find(({ id }) => id === second)).toMatchObject({ folder: horcrux, shellIn: horcrux });
  // it stays so without the one that was there first, and as another Ovis reads it
  await runtime.change({ do: "close", pane: first });
  expect(await shown()).toEqual(["horcrux", horcrux, "trunk"]);
  expect((await live.runtimeOfAnother!().read()).workspaces).toMatchObject([{ name: "horcrux", folder: horcrux }]);
  // what somebody calls it stays, also where that is the name of the folder
  await runtime.change({ do: "name_workspace", workspace, name: "horcrux" });
  await runtime.type(second, { command: "cd ../daily" });
  await until(shown, ([, folder]) => folder === daily);
  expect(await shown()).toEqual(["horcrux", daily, undefined]);
}, 30_000);
