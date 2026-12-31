import { expect, it, setSystemTime } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { herdr } from "./herdr.ts";

it("takes a terminal that herdr names no processes of for one whose shell is still to come", async () => {
  const folder = mkdtempSync(join(tmpdir(), "herdr-")), socket = process.platform === "win32" ? `\\\\.\\pipe\\ovis-test-${crypto.randomUUID()}` : join(folder, "herdr.sock");
  const answers: Record<string, object> = {
    "pane.get": { pane: { pane_id: "w1:p1", terminal_id: "t1", agent_status: "unknown", cwd: "C:\\shop" } },
    // as herdr 0.9.3 says it on Windows of one that was just opened
    "pane.process_info": { process_info: { pane_id: "w1:p1", shell_pid: 12 } },
  };
  const server = Bun.listen({ unix: socket, socket: { data(connection, line) {
    const { id, method } = JSON.parse(line.toString()) as { id: string; method: string };
    connection.write(`${JSON.stringify({ id, result: answers[method] })}\n`);
  } } });
  try {
    expect(await herdr(socket).running("w1:p1")).toEqual({ folder: "C:\\shop", session: null, processes: [] });
  } finally { server.stop(true); rmSync(folder, { recursive: true, force: true }); }
});

it("does not go on with a move in a herdr that was started anew after it was looked at", async () => {
  const folder = mkdtempSync(join(tmpdir(), "herdr-")), socket = process.platform === "win32" ? `\\\\.\\pipe\\ovis-test-${crypto.randomUUID()}` : join(folder, "herdr.sock");
  const heard: string[] = [], area = { x: 0, y: 0, width: 80, height: 24 };
  let run = "first";
  const pane = (id: string, tab: string) => ({ pane_id: id, terminal_id: `${id}.t`, tab_id: tab, workspace_id: "w1", agent_status: "unknown", cwd: "/", focused: false, revision: 0 });
  const layout = (tab: string, id: string) => ({ workspace_id: "w1", tab_id: tab, zoomed: false, area, focused_pane_id: id, panes: [{ pane_id: id, focused: true, rect: area }], splits: [] });
  const snapshot = { version: "0.9.5", protocol: 1, focused_workspace_id: "w1", focused_tab_id: "w1:t1", focused_pane_id: "w1:p1", workspaces: [{ workspace_id: "w1", label: "shop", number: 1, active_tab_id: "w1:t1", focused: true, pane_count: 2, tab_count: 2, agent_status: "unknown" }],
    tabs: ["w1:t1", "w1:t2"].map((tab_id, at) => ({ tab_id, workspace_id: "w1", label: `${at + 1}`, number: at + 1, focused: at === 0, pane_count: 1, agent_status: "unknown" })), panes: [pane("w1:p1", "w1:t1"), pane("w1:p2", "w1:t2")], layouts: [layout("w1:t1", "w1:p1"), layout("w1:t2", "w1:p2")], agents: [] };
  const server = Bun.listen({ unix: socket, socket: { data(connection, line) {
    const { id, method } = JSON.parse(line.toString()) as { id: string; method: string };
    heard.push(method);
    connection.write(`${JSON.stringify({ id, result: { snapshot } })}\n`);
    run = "second";
  } } });
  try {
    await expect(herdr(socket).change({ do: "put", pane: "w1:p1", beside: "w1:p2", side: "right", from: "w1:t1", in: "w1:t2" }, undefined, () => { if (run !== "first") throw new Error("It is another one by now"); })).rejects.toThrow("It is another one by now");
    expect(heard).toEqual(["session.snapshot"]);
  } finally { server.stop(true); rmSync(folder, { recursive: true, force: true }); }
});

it("types nothing into a herdr that was started anew, nor moves a pane there, while the last call before was still on its way", async () => {
  const folder = mkdtempSync(join(tmpdir(), "herdr-")), socket = process.platform === "win32" ? `\\\\.\\pipe\\ovis-test-${crypto.randomUUID()}` : join(folder, "herdr.sock");
  const typed: string[] = [];
  let run = "first";
  const server = Bun.listen({ unix: socket, socket: {
    // it is another one by the time somebody is let in
    open() { run = "second"; },
    data(connection, line) {
      const { id, method } = JSON.parse(line.toString()) as { id: string; method: string };
      typed.push(method);
      connection.write(`${JSON.stringify({ id, result: {} })}\n`);
    },
  } });
  try {
    const runtime = herdr(socket), stays = (wanted: string) => (): void => { if (run !== wanted) throw new Error(`It is the ${run} by now`); };
    for (const input of [{ text: "Go on" }, { key: "enter" }]) { run = "first"; await expect(runtime.type("w1:p1", input, undefined, stays("first"))).rejects.toThrow("It is the second by now"); }
    run = "first";
    await expect(runtime.change({ do: "put", pane: "w1:p1", beside: "w1:p2", side: "left", from: "w1:t1", in: "w1:t1" }, undefined, stays("first"))).rejects.toThrow("It is the second by now");
    expect(typed).toEqual([]);
    // and the next one goes as ever
    await runtime.type("w1:p1", { key: "enter" }, undefined, stays("second"));
    expect(typed).toEqual(["pane.send_keys"]);
  } finally { server.stop(true); rmSync(folder, { recursive: true, force: true }); }
});

it("names an agent that herdr does not, by its title and what runs there, for as long as it runs", async () => {
  const folder = mkdtempSync(join(tmpdir(), "herdr-")), socket = process.platform === "win32" ? `\\\\.\\pipe\\ovis-test-${crypto.randomUUID()}` : join(folder, "herdr.sock");
  const area = { x: 0, y: 0, width: 80, height: 24 }, titles: Record<string, string> = { "w1:p1": "◇  Ready (shop)", "w1:p2": "◇  Ready (shop)", "w1:p3": "notes" };
  const runs: Record<string, string[]> = { "w1:p1": ["node", "/usr/bin/gemini"], "w1:p2": ["vim", "notes"] }, ids = Object.keys(titles), asked: string[] = [];
  const paneOf = (id: string) => ({ pane_id: id, terminal_id: `${id}.t`, tab_id: `${id}.tab`, workspace_id: "w1", agent: null, agent_status: "unknown", cwd: "/shop", terminal_title: titles[id] });
  const answers = (method: string, pane: string): object => method === "session.snapshot" ? { snapshot: { version: "0.9.5", focused_pane_id: "w1:p3", workspaces: [{ workspace_id: "w1", label: "shop", active_tab_id: "w1:p1.tab" }],
    tabs: ids.map((id) => ({ tab_id: `${id}.tab`, workspace_id: "w1", label: id })), panes: ids.map(paneOf), layouts: ids.map((id) => ({ tab_id: `${id}.tab`, zoomed: false, area, focused_pane_id: id, panes: [{ pane_id: id, rect: area }], splits: [] })), agents: [] } }
    : method === "pane.process_info" ? { process_info: { shell_pid: 1, foreground_process_group_id: 7, foreground_processes: [{ pid: 7, argv: runs[pane] }] } } : method === "pane.get" ? { pane: paneOf(pane) } : { agents: [] };
  const server = Bun.listen({ unix: socket, socket: { data(connection, line) {
    const { id, method, params } = JSON.parse(line.toString()) as { id: string; method: string; params?: { pane_id?: string } };
    if (method === "pane.process_info") asked.push(params!.pane_id!);
    connection.write(`${JSON.stringify(method === "agent.get" ? { id, error: { code: "agent_not_found", message: "none" } } : { id, result: answers(method, params?.pane_id ?? "") })}\n`);
  } } });
  try {
    const runtime = herdr(socket), read = async () => (await runtime.read()).panes.map(({ agent, status }) => [agent?.id ?? null, status]);
    expect(await read()).toEqual([["gemini", "idle"], [null, "unknown"], [null, "unknown"]]);
    await read();
    expect(asked).toEqual(["w1:p1", "w1:p2", "w1:p3"]);
    titles["w1:p1"] = "✦  Working… (shop)";
    expect((await read())[0]).toEqual(["gemini", "working"]);
    titles["w1:p1"] = "◇  Ready (shop)";
    const { panes: [first], marks } = await runtime.read();
    expect(first).toMatchObject({ status: "done", since: expect.any(Number) });
    expect(await runtime.state("w1:p1")).toMatchObject({ agent: "gemini", status: "done", mark: marks.get("w1:p1")! });
    // one that was killed leaves its title to the shell
    runs["w1:p1"] = ["bash"];
    setSystemTime(Date.now() + 3_000);
    expect((await read())[0]).toEqual([null, "unknown"]);
    expect(await runtime.state("w1:p1")).toBeNull();
    expect(await runtime.state("w1:p3")).toBeNull();
  } finally { setSystemTime(); server.stop(true); rmSync(folder, { recursive: true, force: true }); }
});
