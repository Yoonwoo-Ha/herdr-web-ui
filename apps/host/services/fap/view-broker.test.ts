import { expect, it } from "bun:test";
import { chmodSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { VIEW_LEASE_MS, VIEW_LIMIT } from "../../../../packages/protocol/fap-views.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import type { NativeTask } from "../../../../packages/protocol/native-task.ts";
import { ViewBroker } from "./view-broker.ts";

const host = crypto.randomUUID(), thread = crypto.randomUUID();
const terminal = { terminal_id: "t1", instance_id: crypto.randomUUID(), provider: "herdr-core" };
const page = { paneId: "t1", panelId: "bp_123456", controlId: crypto.randomUUID() };
const sdp = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n";
const task: NativeTask = { id: crypto.randomUUID(), hostId: host, threadId: thread, backend: "fap", agent: "agy", from: "p1",
  createdAt: 1, updatedAt: 2, state: "done", report: { summary: "private", artifacts: [], outcome: "completed" } };

function setup() {
  let clock = 1;
  const tasks = [task];
  const broker = new ViewBroker({ browser: id => id === "t1" ? page : null, tasks: () => tasks }, () => clock);
  const signal = (action: string, body: object, local = true) => broker.signal(host, thread, { action, ...body }, local);
  return { tasks, broker, signal, advance: (ms: number) => { clock += ms; } };
}

it("scopes reports, refuses ambiguous results and omits private values from hints", () => {
  const { broker, tasks } = setup();
  expect(broker.refs("other", thread)).toEqual({});
  expect(broker.refs(host, "other")).toEqual({});
  const view = broker.refs(host, thread, terminal);
  expect(view.artifact_ref?.task_id).toBe(task.id);
  expect(view.browser_ref?.control_id).toBe(page.controlId);
  expect(JSON.stringify(view)).not.toContain("private");
  tasks.push(task);
  expect(broker.refs(host, thread).artifact_ref).toBeUndefined();
});

it("only a local publisher may start, answer or end a particular share", () => {
  const { broker, signal, advance } = setup();
  expect(signal("publish", {}, false)).toBeNull();
  const start = signal("publish", {}) as { publisher: string; shareId: string };
  expect(signal("publish", {})).toBeNull();
  const { shareId } = start;
  expect(broker.refs(host, thread).desktop_ref).toEqual({ provider: "ovis", share_id: shareId });
  expect(broker.refs(host, "other").desktop_ref).toBeUndefined();
  expect(signal("offer", { shareId, sdp: sdp + "m=audio 0" })).toBeNull();
  expect(signal("offer", { shareId, sdp: sdp + "m=application 0" })).toBeNull();
  const viewer = signal("offer", { shareId, sdp }, false) as { peer: string };
  expect(signal("heartbeat", { shareId })).toBeNull();
  expect(signal("heartbeat", start)).toEqual({ peers: [{ ...viewer, sdp }] });
  expect(signal("answer", { ...start, ...viewer, sdp }, false)).toBeNull();
  expect(signal("answer", { ...start, ...viewer, sdp })).toEqual({});
  expect(signal("answer", { ...start, ...viewer, sdp })).toBeNull();
  expect(signal("receive", { shareId, ...viewer }, false)).toEqual({ sdp });
  expect(signal("stop", { shareId })).toBeNull();
  expect(signal("leave", { shareId, ...viewer })).toEqual({});
  expect(signal("heartbeat", start)).toEqual({ peers: [] });
  for (let i = 0; i < VIEW_LIMIT; i++) expect(signal("offer", { shareId, sdp })).not.toBeNull();
  expect(signal("offer", { shareId, sdp })).toBeNull();
  advance(VIEW_LEASE_MS);
  expect(signal("heartbeat", start)).toBeNull();
  expect(broker.refs(host, thread).desktop_ref).toBeUndefined();
  expect(signal("publish", {})).not.toEqual(start);
  expect(signal("stop", start)).toBeNull();
  broker.stop();
});

it("only relays preview frames with an explicit choice and forgets them on stop, timeout and replacement", () => {
  const { broker, signal, advance } = setup();
  const frame = "data:image/jpeg;base64,/9j/AA==";
  const direct = signal("publish", {})!;
  expect(signal("picture", { ...direct, frame })).toBeNull();
  broker.drop(host, thread);
  const start = signal("publish", { preview: true }) as { publisher: string; shareId: string };
  const { shareId } = start;
  expect(broker.preview(host, thread)).toBeTrue();
  expect(signal("picture", { ...start, frame }, false)).toBeNull();
  expect(signal("picture", { shareId, frame })).toBeNull();
  expect(signal("picture", { ...start, frame: "data:image/svg+xml;base64,AA==" })).toBeNull();
  expect(signal("picture", { ...start, frame: frame.repeat(10_000) })).toBeNull();
  expect(signal("preview", { shareId })).toEqual({ frame: null });
  expect(signal("picture", { ...start, frame })).toEqual({});
  expect(signal("preview", { shareId }, false)).toEqual({ frame });
  expect(signal("preview", { shareId: "wrong" })).toBeNull();
  expect(JSON.stringify(broker.refs(host, thread))).not.toContain(frame);
  expect(signal("stop", start)).toEqual({});
  expect(signal("preview", { shareId })).toBeNull();
  const next = signal("publish", { preview: true }) as typeof start;
  expect(next.shareId).not.toBe(shareId);
  expect(signal("preview", next)).toEqual({ frame: null });
  expect(signal("picture", { ...next, frame })).toEqual({});
  advance(VIEW_LEASE_MS);
  expect(signal("preview", next)).toBeNull();
});

it.skipIf(process.platform === "win32")("only listens in a private directory and only gives the driver identifiers", () =>
  withTempDir("view-ipc-", async dir => {
    const { broker } = setup();
    const unix = join(realpathSync(dir), "refs.sock");
    chmodSync(dir, 0o755);
    expect(() => broker.listen(unix)).toThrow();
    chmodSync(dir, 0o700);
    broker.listen(unix);
    try {
      const response = await fetch("http://localhost/refs", { unix, method: "POST", body: JSON.stringify({ thread, hostId: host, terminal }) });
      expect(await response.json()).toEqual(broker.refs(host, thread, terminal));
      expect((await fetch("http://localhost/frames", { unix })).status).toBe(404);
    } finally { broker.stop(); }
  }));
