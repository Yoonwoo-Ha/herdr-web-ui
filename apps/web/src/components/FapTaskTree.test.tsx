import { afterEach, expect, it } from "bun:test";
import { act, createElement } from "react";
import type { NativeTask } from "../../../../packages/protocol/native-task.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { fapSocketPath } from "../lib/fap/link.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import type { Transport, WebSocketLike } from "../lib/transport.ts";
import { FapTaskTree, type FapTaskTreeProps } from "./FapTaskTree.tsx";

let page: Page;
afterEach(async () => { await page.close(); });

const native: NativeTask = {
  id: "t1", from: "source", to: "worker", workspaceId: "w1", agent: "agy",
  createdAt: 0, updatedAt: 1, state: "working", waiting: true,
};
const thread = "00000000-0000-7000-8000-0000000000c1";
const background: NativeTask = {
  id: "t2", from: "worker", workspaceId: "w1", agent: "codex", backend: "fap", parentId: "t1",
  threadId: thread, hostId: "host", createdAt: 2, updatedAt: 3, state: "done",
  report: { outcome: "completed", summary: "<b>Data</b>", artifacts: ["check.txt", "<img src=bad />"] },
};

function setup(tasks: readonly NativeTask[], host = "host") {
  page = openPage();
  const calls: string[] = [];
  const frames: string[] = [];
  const navigated: unknown[] = [];
  const transport: Transport = {
    kind: "native",
    fetch: async (input, init) => {
      const url = new URL(String(input instanceof Request ? input.url : input), "http://localhost");
      calls.push(`${init?.method} ${url.pathname}${url.search}`);
      if (url.searchParams.has("id")) return Response.json(background);
      return Response.json({ tasks });
    },
    openSocket(path) {
      frames.push(path);
      const socket = {
        OPEN: 1,
        readyState: 0,
        onopen: null as (() => void) | null,
        onmessage: null as ((event: { data: string }) => void) | null,
        send(input: string) {
          const frame = JSON.parse(input);
          frames.push(frame.method);
          const result = { link: 1, wire: 1, access: "read", preset_ceiling: "read-only", ops: ["thread_read"], host_id: host };
          queueMicrotask(() => socket.onmessage?.({ data: JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }) }));
        },
        close() { socket.readyState = 3; },
      };
      queueMicrotask(() => { socket.readyState = 1; socket.onopen?.(); });
      return socket as unknown as WebSocketLike;
    },
    openEventSource() { throw new Error("Unexpected event source"); },
    resourceUrl: path => path,
  };
  const props: FapTaskTreeProps = {
    workspaceId: "w1", bootId: "boot", transport, readOnly: false,
    onThreadChange: (id, agent) => { navigated.push({ id, agent }); },
    onOpenPane: paneId => { navigated.push({ paneId }); return true; },
  };
  const render = (options: Partial<FapTaskTreeProps> = {}) =>
    page.render(createElement(SettingsProvider, { children: createElement(FapTaskTree, { ...props, ...options }) }));
  const click = async (selector: string) => {
    await act(async () => { page.one<HTMLButtonElement>(selector).click(); });
  };
  return { calls, frames, navigated, render, click, transport };
}

it("groups verified workspace assignments, reports paths as text, and opens the requested worker only on click", async () => {
  const { calls, frames, navigated, render, click } = setup([
    background, native, { ...native, id: "outside", to: "private-pane", workspaceId: "other" },
    { ...background, id: "unscoped", workspaceId: "", state: "working" },
  ]);
  await render();
  expect(calls).toEqual(["GET /api/native-tasks"]);
  expect(frames).toEqual([]);
  expect(page.container.querySelectorAll("li")).toHaveLength(2);
  const parent = page.one('[data-task-id="t1"]');
  expect(parent.textContent).toContain("Waiting for your answer");
  const child = page.one('[data-task-id="t1"] [data-task-id="t2"]');
  expect(child.textContent).toContain("Reported complete");
  expect(child.textContent).toContain("<b>Data</b>");
  expect(child.textContent).toContain("check.txt");
  expect(child.querySelector("img, b, a")).toBeNull();
  expect(page.container.textContent).not.toContain("private-pane");
  await click('button[title="worker"]');
  expect(navigated).toEqual([{ paneId: "worker" }]);
  await click(`button[title="${thread}"]`);
  expect(navigated).toEqual([{ paneId: "worker" }, { id: thread, agent: "codex" }]);
  expect(frames).toEqual([fapSocketPath(undefined, "read"), "hello"]);
});

it("reports a native pane that disappeared after listing and clears the warning on a successful jump", async () => {
  const { render, click, frames, calls } = setup([native]);
  let available = false;
  await render({ onOpenPane: id => available && id === "worker" });
  await click('button[title="worker"]');
  expect(page.one('[role="alert"]').textContent).toContain("Worker terminal unavailable");
  available = true;
  await click('button[title="worker"]');
  expect(page.container.querySelector('[role="alert"]')).toBeNull();
  expect(calls).toEqual(["GET /api/native-tasks"]);
  expect(frames).toEqual([]);
});

it("does not send a request as a watcher, with an unverified workspace, or before a boot ID is known", async () => {
  const { calls, render } = setup([native]);
  await render({ readOnly: true });
  await render({ workspaceId: "" });
  await render({ bootId: "" });
  expect(calls).toEqual([]);
  await render();
  expect(page.container.textContent).toContain("Antigravity");
  await render({ readOnly: true });
  expect(page.container.textContent).not.toContain("Antigravity");
  expect(calls).toHaveLength(1);
});

it("refreshes only a live task in this workspace and refuses navigation to a replacement host", async () => {
  const { report: _report, ...active } = background;
  const { calls, navigated, render, click } = setup([
    { ...active, state: "working" },
    { ...active, state: "working", id: "elsewhere", workspaceId: "other" },
  ], "replacement");
  await render();
  expect(calls).toEqual(["GET /api/native-tasks", "GET /api/native-tasks?id=t2"]);
  expect(page.container.textContent).toContain("Reported complete");
  await click(`button[title="${thread}"]`);
  expect(navigated).toEqual([]);
  expect(page.one('[role="alert"]').textContent).toContain("unavailable on the current host");
});

it("does not show a late report from the previous PC or workspace", async () => {
  const { render, transport } = setup([]);
  const pending = Promise.withResolvers<Response>();
  let signal: AbortSignal | null | undefined;
  await render({ transport: { ...transport, fetch: async (_, init) => { signal = init?.signal; return pending.promise; } } });
  await render({ workspaceId: "other", bootId: "replacement" });
  expect(signal?.aborted).toBe(true);
  await act(async () => { pending.resolve(Response.json({ tasks: [background] })); });
  expect(page.container.textContent).not.toContain("Data");
  expect(page.container.querySelector("li")).toBeNull();
});

it("keeps orphaned and cyclic task rows visible once and refreshes the journal on demand", async () => {
  const { render, click, calls } = setup([
    { ...native, parentId: "child" },
    { ...native, id: "child", parentId: "t1" },
    { ...native, id: "independent", parentId: "gone" },
  ]);
  await render();
  expect(page.container.querySelectorAll("li")).toHaveLength(3);
  await click("header button");
  expect(calls).toEqual(["GET /api/native-tasks", "GET /api/native-tasks"]);
});

const delegated = { ...native, delegationId: "delegation", waiting: false };
const running: NativeTask = {
  id: "t2", from: "worker", workspaceId: "w1", agent: "codex", backend: "fap",
  threadId: thread, turnId: "t0001", hostId: "host", createdAt: 2, updatedAt: 3, state: "working",
};

function controls(task: NativeTask) {
  const { transport, render } = setup([]);
  const writes: unknown[] = [];
  const state = { read: async () => task, uncertain: false };
  transport.fetch = async (input, init) => {
    if (init?.method === "POST") {
      expect(String(input instanceof Request ? input.url : input)).toBe("/api/native-tasks/cancel");
      writes.push(JSON.parse(typeof init.body === "string" ? init.body : "{}"));
      if (state.uncertain) throw new TypeError("Connection lost");
      return Response.json({ ...task, state: task.backend ? "cancelled" : "released" });
    }
    if (String(input instanceof Request ? input.url : input).endsWith("?id=" + task.id)) return Response.json(await state.read());
    return Response.json({ tasks: [task] });
  };
  const press = async (label: string) => {
    const button = [...page.container.querySelectorAll("button")].find(item => item.textContent === label);
    if (!button) throw new Error("Control missing: " + label);
    await act(async () => { button.click(); });
  };
  return { state, writes, press, render };
}

it("reserves release for the owner and explains that the native worker keeps running", async () => {
  const { render, press, writes } = controls(delegated);
  await render({ owner: false });
  expect(page.container.textContent).not.toContain("Stop waiting");
  await render({ owner: true });
  await press("Stop waiting");
  expect(page.container.textContent).toContain("stay open");
  await press("Cancel");
  expect(writes).toEqual([]);
  await press("Stop waiting");
  await press("Stop waiting");
  expect(writes).toEqual([{ id: "t1", by: "source" }]);
  expect(page.container.textContent).toContain("Released");
});

for (const state of ["opening", "sent"] as const) {
  it("lets only the owner take back a borrowed assignment while " + state, async () => {
    const { render, press, writes } = controls({ ...native, state, surface: "terminal-borrowed",
      ...(state === "sent" && { delegationId: "d", threadId: thread }) });
    await render({ owner: false });
    expect(page.container.textContent).not.toContain("Take back control");
    await render({ owner: true });
    await press("Take back control");
    await press("Take back control");
    expect(writes).toEqual([{ id: "t1", by: "source" }]);
  });
}

it("interrupts only the recorded FAP turn and never replays an unconfirmed write", async () => {
  const { state, render, press, writes } = controls(running);
  state.uncertain = true;
  await render({ owner: true });
  await press("Stop turn");
  expect(writes).toEqual([]);
  await press("Stop turn");
  expect(writes).toEqual([{ id: "t2", by: "worker", backend: "fap" }]);
  expect(page.one('[role="alert"]').textContent).toContain("not confirmed");
  expect(page.container.textContent).not.toContain("Stop turn");
});

it("asks for new confirmation if a queued turn starts running", async () => {
  const { state, render, press, writes } = controls({ ...running, state: "accepted" });
  await render({ owner: true });
  await press("Stop turn");
  state.read = async () => running;
  await press("Stop turn");
  expect(writes).toEqual([]);
  expect(page.container.textContent).toContain("Stop turn");
  expect(page.container.textContent).not.toContain("stay open");
});

it("a change of role or workspace during confirmation cannot send a cancel", async () => {
  const { state, render, press, writes } = controls(running);
  const pending = Promise.withResolvers<NativeTask>();
  await render({ owner: true });
  await press("Stop turn");
  state.read = () => pending.promise;
  await press("Stop turn");
  await render({ owner: false, workspaceId: "another" });
  await act(async () => { pending.resolve(running); });
  expect(writes).toEqual([]);
});
