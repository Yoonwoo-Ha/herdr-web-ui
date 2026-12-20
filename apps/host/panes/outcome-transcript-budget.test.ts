import { expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { join } from "node:path";
import { tempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import * as conversation from "./conversation.ts";
import * as transcriptState from "./transcript-state.ts";
import * as transcriptPaths from "./transcript-paths.ts";
import * as client from "../herdr/client.ts";
import { commandInvocations } from "./outcome.ts";
import { chatSent, noteSubmitted } from "./command-sends.ts";
import { handlePromptRequest } from "./prompt.ts";
import type { PanePromptResponse } from "../../../packages/protocol/protocol.ts";

const realStat = fs.statSync;
const claudeAt = (path: string) => async () => {
  const proven = realStat(path, { bigint: true });
  return { source: "claude-transcript" as const, path, claudeFile: `${proven.dev}:${proven.ino}` };
};

function expectBoundedRead(reads: ReturnType<typeof spyOn<typeof fs, "readSync">>) {
  const bytes = reads.mock.results.reduce((sum, result) =>
    sum + (result.type === "return" && typeof result.value === "number" ? result.value : 0), 0);
  expect(bytes).toBeGreaterThan(0);
  expect(bytes).toBeLessThanOrEqual(conversation.TRANSCRIPT_WINDOW_BYTES);
}

const at = Date.parse("2026-10-20T00:00:00Z");
const line = (record: object) => JSON.stringify(record) + "\n";
const message = (id: string, parentId: string | null) => line({ type: "message", id, parentId });
const branch = message("root", null) + message("a0", "root");
const header = line({ type: "session", id: "session", version: 3 });

function transcript(initial: string, source: "pi" | "claude" = "pi") {
  const root = tempDir("outcome-transcript-");
  const path = join(root, "session.jsonl");
  fs.writeFileSync(path, initial);
  const binding = spyOn(transcriptPaths, "paneTranscript");
  if (source === "pi") binding.mockResolvedValue({ source: "pi-transcript", path });
  else binding.mockImplementation(claudeAt(path));
  return {
    root, path,
    read: () => transcriptPaths.readCommandTranscript(root),
    append: (records: string) => fs.appendFileSync(path, records),
    [Symbol.dispose]() {
      binding.mockRestore();
      chatSent.delete(root);
      transcriptState.forgetTranscriptState();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

// Only the links vary. Serialize the 1 MiB message once while keeping each real file and window.
const payload = (mib: number) => JSON.stringify({ role: "assistant", content: "x".repeat(mib * 1024 * 1024) });
const oneMiB = payload(1);
function entry(id: string, parentId: string | null, mib = 1) {
  return `{"type":"message","id":${JSON.stringify(id)},"parentId":${JSON.stringify(parentId)},"message":${mib === 1 ? oneMiB : payload(mib)}}\n`;
}

function appendChain(session: ReturnType<typeof transcript>, prefix: string, count: number, parent: string | null = null, start = 0) {
  for (let i = start; i < start + count; i++) {
    const id = prefix + i;
    session.append(entry(id, parent));
    parent = id;
  }
}

function modelResult(id: string, parentId: string, delay: number, provider?: string) {
  return line({ type: "model_change", id, parentId, timestamp: new Date(at + delay).toISOString(), provider, modelId: "chosen-model" });
}

function promptFor(root: string, status = "working") {
  const pane = { pane_id: root, terminal_id: "term", workspace_id: "w", tab_id: "t", focused: false, revision: 0,
    agent: "pi", agent_status: status, cwd: root };
  const clock = spyOn(Date, "now").mockReturnValue(at + 30);
  const snapshot = spyOn(client, "sessionSnapshot").mockResolvedValue({
    panes: [pane], layouts: [], agents: [], workspaces: [], tabs: [], protocol: 22, version: "fixture",
  });
  const screen = spyOn(client, "paneRead").mockResolvedValue({ ...pane, text: "", source: "detection", format: "text", truncated: false });
  const url = new URL(`http://localhost/api/pane/prompt?pane_id=${encodeURIComponent(root)}`);
  async function outcomes() {
    const response = await handlePromptRequest(new Request(url), url);
    expect(response?.status).toBe(200);
    const shown: PanePromptResponse = await response?.json();
    return shown.outcomes ?? [];
  }
  return {
    send(id: string, sentAt = at) {
      const text = "/model chosen-model";
      noteSubmitted(root, text, { id, text, at: sentAt, agent: "pi", identity: JSON.stringify([pane.terminal_id, undefined]),
        screen: "", store: null, form: null, invocations: commandInvocations("pi", text, []) });
    },
    outcomes,
    latest: async () => (await outcomes()).at(-1),
    [Symbol.dispose]() {
      screen.mockRestore();
      snapshot.mockRestore();
      clock.mockRestore();
    },
  };
}

it.each([20, 128])("resolves a Chat model send from a %i MiB pi session within the read budget", async (megabytes) => {
  using session = transcript(header);
  appendChain(session, "entry-", megabytes);
  session.append(modelResult("selected", `entry-${megabytes - 1}`, 10, "fixture"));
  using prompt = promptFor(session.root, "idle");
  using reads = spyOn(fs, "readSync");
  prompt.send("model");
  expect(await prompt.latest()).toMatchObject({ state: "result-observed", evidence: [{ kind: "transcript" }] });
  expectBoundedRead(reads);
});

it("keeps resolving a pi send while appends slide the window of a session over 16 MiB", async () => {
  using session = transcript(header);
  appendChain(session, "entry-", 20);
  using prompt = promptFor(session.root);
  prompt.send("sliding-model");
  expect(await prompt.latest()).toMatchObject({ state: "accepted", evidence: [] });
  session.append(entry("entry-20", "entry-19"));
  expect(await prompt.latest()).toMatchObject({ state: "accepted", evidence: [] });
  session.append(modelResult("selected", "entry-20", 10, "fixture"));
  expect(await prompt.latest()).toMatchObject({ state: "result-observed", evidence: [{ kind: "transcript" }] });
});

it("does not complete a pi send from another branch whose first entry heads the slid window", async () => {
  using session = transcript(header);
  appendChain(session, "a", 20);
  using prompt = promptFor(session.root);
  prompt.send("branch-cut-model");
  expect(await prompt.latest()).toMatchObject({ state: "accepted" });
  appendChain(session, "b", 15, "a0");
  session.append(modelResult("chosen", "b14", 10));
  expect(await prompt.latest()).toMatchObject({ state: "accepted", evidence: [] });
});

it("keeps a pi branch's identity while its fork slides to the head of the window and out", async () => {
  using session = transcript([entry("e0", null), entry("e1", "e0"), entry("e2", "e1"), entry("e3", "e2"),
    entry("fork", "e1"), ...Array.from({ length: 13 }, (_, index) => entry(`f${index}`, index ? `f${index - 1}` : "fork"))].join(""));
  const first = await session.read();
  expect(first).not.toBeNull();
  let parent = "f12";
  for (let step = 0; step < 12; step++) {
    session.append(entry(`g${step}`, parent));
    parent = `g${step}`;
    expect((await session.read())?.identity).toBe(first?.identity);
  }
});

it("names a fork made after the pi branch's last entry afresh, though that entry is still on the path", async () => {
  using session = transcript(branch);
  const before = await session.read();
  session.append(message("a1", "a0") + message("b0", "a0")
    + line({ type: "model_change", id: "chosen", parentId: "b0", modelId: "chosen-model" }));
  const after = await session.read();
  expect(after?.records.map(({ entry }) => entry.id)).toEqual(["root", "a0", "b0", "chosen"]);
  expect(after?.identity).not.toBe(before?.identity);
});

it("completes a pi send bound to a branch after the session leaves it and /tree comes back (#1879)", async () => {
  using session = transcript(branch + message("a1", "a0"));
  using prompt = promptFor(session.root);
  prompt.send("branch-return-model");
  expect(await prompt.latest()).toMatchObject({ state: "accepted", evidence: [] });
  session.append(message("b0", "root"));
  expect(await prompt.latest()).toMatchObject({ state: "accepted", evidence: [] });
  session.append(modelResult("chosen", "a1", 10));
  expect(await prompt.latest()).toMatchObject({ state: "result-observed", evidence: [{ kind: "transcript" }] });
});

it("does not credit a pi send with a later identical send's result when its own went to the branch the session visited", async () => {
  using session = transcript(branch + message("a1", "a0"));
  using prompt = promptFor(session.root);
  prompt.send("first", at);
  await prompt.outcomes();
  session.append(message("b0", "root"));
  await prompt.outcomes();
  session.append(modelResult("first-result", "b0", 5));
  await prompt.outcomes();
  prompt.send("second", at + 10);
  session.append(modelResult("second-result", "a1", 15));
  const shown = await prompt.outcomes();
  const first = shown.find(({ id }) => id === "first");
  expect(first).toBeDefined();
  expect(first?.state).not.toBe("result-observed");
  expect(shown.find(({ id }) => id === "second")).toMatchObject({ state: "result-observed",
    evidence: [{ kind: "transcript", at: new Date(at + 15).toISOString() }] });
});

it("keeps a pi branch when the session goes to another branch and back to its last entry between two polls", async () => {
  using session = transcript(branch);
  const before = await session.read();
  session.append(message("b0", "root") + message("a1", "a0"));
  const after = await session.read();
  expect(after?.records.map(({ entry }) => entry.id)).toEqual(["root", "a0", "a1"]);
  expect(after?.identity).toBe(before?.identity);
});

it("names a pi branch afresh on coming back to its last entry when something else was written under that entry", async () => {
  using session = transcript(branch);
  const before = await session.read();
  session.append(message("b0", "root"));
  expect((await session.read())?.identity).not.toBe(before?.identity);
  session.append(message("a1", "a0") + line({ type: "model_change", id: "chosen", parentId: "a0", modelId: "chosen-model" }));
  const after = await session.read();
  expect(after?.records.map(({ entry }) => entry.id)).toEqual(["root", "a0", "chosen"]);
  expect(after?.identity).not.toBe(before?.identity);
});

it("does not take a later entry that reuses a remembered pi branch's last id for that branch", async () => {
  using session = transcript(branch + message("a1", "a0"));
  const before = await session.read();
  session.append(entry("b0", "root", 15));
  await session.read();
  session.append(message("a1", "b0"));
  expect(await session.read()).toBeNull();
  session.append(entry("b1", "a1", 2));
  const after = await session.read();
  expect(after?.records.map(({ entry }) => entry.id)).toEqual(["a1", "b1"]);
  expect(after?.identity).not.toBe(before?.identity);
});

it("names a pi branch afresh when an append cuts its last entry away and forks after the window's first entry", async () => {
  using session = transcript(header);
  appendChain(session, "a", 20);
  const before = await session.read();
  expect(before?.records.at(-1)?.entry.id).toBe("a19");
  appendChain(session, "h", 14, "a19");
  session.append(entry("k", "h0") + line({ type: "model_change", id: "chosen", parentId: "k", modelId: "chosen-model" }));
  const after = await session.read();
  expect(after?.records.map(({ entry }) => entry.id)).toEqual(["h0", "k", "chosen"]);
  expect(after?.identity).not.toBe(before?.identity);
});

it("keeps a pi branch when an append cuts its last entry out of the window", async () => {
  using session = transcript(header);
  appendChain(session, "a", 20);
  const before = await session.read();
  expect(before?.records.at(-1)?.entry.id).toBe("a19");
  appendChain(session, "a", 15, "a19", 20);
  const after = await session.read();
  expect(after?.records[0]?.entry.id).toBe("a20");
  expect(after?.identity).toBe(before?.identity);
});

it("withholds pi evidence when a missing parent is not explained by a window cutoff", async () => {
  using session = transcript(line({ type: "model_change", id: "leaf", parentId: "missing", modelId: "chosen-model" }));
  expect(await session.read()).toBeNull();
});

it("parses only appended records after validating the entire retained tail", async () => {
  const record = (modelId: string) => line({ type: "model_change", modelId });
  using session = transcript(record("old").repeat(1000), "claude");
  using reads = spyOn(fs, "readSync");
  using parses = spyOn(JSON, "parse");
  await session.read();
  reads.mockClear();
  parses.mockClear();
  session.append(record("new"));
  const result = await session.read();
  expect(result?.records).toHaveLength(1001);
  expect(parses.mock.calls.length).toBeLessThanOrEqual(5);
  expectBoundedRead(reads);
});

it("resolves pi evidence only on the fully contained active branch", async () => {
  const entries = [
    { id: "root", parentId: null, type: "model_change", modelId: "root-model" },
    { id: "abandoned", parentId: "root", type: "model_change", modelId: "old-model" },
    { id: "leaf", parentId: "abandoned", type: "message", message: { role: "assistant", content: [] } },
  ];
  using session = transcript(entries.map(line).join(""));
  const first = await session.read();
  expect(first?.records.some(({ entry }) => entry.modelId === "old-model")).toBe(true);
  session.append(line({ id: "new", parentId: "root", type: "model_change", modelId: "new-model" }));
  const switched = await session.read();
  expect(switched?.identity).not.toBe(first?.identity);
  expect(switched?.records.some(({ entry }) => entry.modelId === "old-model")).toBe(false);
  expect(switched?.records.some(({ entry }) => entry.modelId === "new-model")).toBe(true);
  session.append(line({ id: "more", parentId: "new", type: "message", message: { role: "assistant", content: [] } }));
  expect((await session.read())?.identity).toBe(switched?.identity);
});

it("validates the full overlapping tail within budget when the window slides", async () => {
  const record = (modelId: string) => line({ type: "model_change", modelId, padding: "x".repeat(64 * 1024) });
  using session = transcript(record("old").repeat(260), "claude");
  using reads = spyOn(fs, "readSync");
  using parses = spyOn(JSON, "parse");
  const first = await session.read();
  const changedOffset = first!.records[1]!.offset;
  reads.mockClear();
  parses.mockClear();
  session.append('{"type":"model_change","modelId":"new"}\n');
  const appended = await session.read();
  expect(appended?.records.at(-1)?.entry.modelId).toBe("new");
  expect(parses.mock.calls.length).toBeLessThanOrEqual(5);
  expectBoundedRead(reads);
  const fd = fs.openSync(session.path, "r+");
  const bad = Buffer.from(record("bad"));
  try { fs.writeSync(fd, bad, 0, bad.length, changedOffset); }
  finally { fs.closeSync(fd); }
  session.append('{"type":"model_change","modelId":"end"}\n');
  reads.mockClear();
  parses.mockClear();
  const rewritten = await session.read();
  expect(rewritten?.records.find(row => row.offset === changedOffset)?.entry.modelId).toBe("bad");
  expect(rewritten?.identity).not.toBe(appended?.identity);
  expect(parses.mock.calls.length).toBeGreaterThan(5);
  expectBoundedRead(reads);
});
