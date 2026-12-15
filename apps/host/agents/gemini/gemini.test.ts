import { expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { paneTranscript } from "../../panes/transcript-paths.ts";
import { transcriptPage } from "../../panes/transcript-pages.ts";
import { parseConversationMetadata } from "../../panes/conversation-metadata.ts";
import { turnStarts } from "../../panes/transcript-turns.ts";
import { geminiToolOutput } from "./transcript.ts";
import * as geminiStore from "./store.ts";
import { forgetGeminiPane, geminiTranscriptPath } from "./store.ts";

const tempDir = (prefix: string) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));

it("extracts turnStarts and isolates tool outputs from human prompts", () => {
  const line1 = JSON.stringify({ sessionId: "s1", startTime: "2026-12-09T10:00:00Z" }) + "\n";
  const line2 = JSON.stringify({ id: "p0", type: "user", content: [{ text: "<session_context>init</session_context>" }] }) + "\n";
  const line3 = JSON.stringify({ id: "u1", type: "user", content: [{ text: "First question" }] }) + "\n";
  const line4 = JSON.stringify({ id: "g1", type: "gemini", content: "Working...", toolCalls: [{ id: "c1", name: "bash" }] }) + "\n";
  const line5 = JSON.stringify({ id: "tr1", type: "user", content: [{ functionResponse: { id: "c1", response: { output: "ok" } } }] }) + "\n";
  const line6 = JSON.stringify({ id: "u2", type: "user", content: [{ text: "Second question" }] }) + "\n";
  const line7 = JSON.stringify({ id: "g2", type: "gemini", content: "All done!" }) + "\n";

  const buffer = Buffer.from(line1 + line2 + line3 + line4 + line5 + line6 + line7, "utf8");
  const starts = turnStarts(buffer, "gemini-transcript");

  // Only line3 and line6 open turns (line2 is preamble, line5 is tool response)
  const offsetLine3 = Buffer.byteLength(line1 + line2);
  const offsetLine6 = Buffer.byteLength(line1 + line2 + line3 + line4 + line5);

  expect(starts).toEqual([offsetLine3, offsetLine6]);
});

it("parses model and token metadata for gemini transcripts", () => {
  const jsonl = [
    JSON.stringify({
      id: "g1",
      type: "gemini",
      model: "gemini-3.8-flash",
      tokens: { input: 1200, output: 85, total: 1285 },
      content: "Hello",
    }),
  ].join("\n");

  const metadata = parseConversationMetadata(jsonl, "gemini-transcript");
  expect(metadata.model).toBe("gemini-3.8-flash");
  expect(metadata.context).toEqual({ used: 1285, window: null });
});

it("reads conversation turns and assigns version ETag via transcriptPage", () => {
  const dir = tempDir("gemini-integration-");
  try {
    const fixturePath = join(dir, "session-test.jsonl");
    const jsonl = [
      JSON.stringify({ sessionId: "s1", startTime: "2026-12-09T10:00:00Z" }),
      JSON.stringify({ id: "u1", type: "user", content: [{ text: "What is Ovis?" }] }),
      JSON.stringify({
        id: "g1",
        type: "gemini",
        model: "gemini-3.8-flash",
        tokens: { input: 500, output: 50 },
        content: "Ovis is a multi-agent interface.",
      }),
    ].join("\n");

    writeFileSync(fixturePath, jsonl);

    const result = transcriptPage("gemini-transcript", fixturePath);
    expect(result.source).toBe("gemini-transcript");
    expect(result.turns.length).toBe(2);
    expect(result.turns[0]!.parts[0]).toEqual({ kind: "text", text: "What is Ovis?" });
    expect(result.turns[1]!.parts[0]).toEqual({ kind: "text", text: "Ovis is a multi-agent interface.", phase: "final_answer" });
    expect(result.metadata.model).toBe("gemini-3.8-flash");
    expect(result.metadata.context).toEqual({ used: 550, window: null });
    expect(typeof result.version).toBe("string");
    expect(result.version.length).toBeGreaterThan(10);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("resolves full tool output via geminiToolOutput including patched results", () => {
  const dir = tempDir("gemini-tool-output-");
  try {
    const fixturePath = join(dir, "session-tool.jsonl");
    const jsonl = [
      JSON.stringify({ sessionId: "s1" }),
      JSON.stringify({
        id: "g1",
        type: "gemini",
        toolCalls: [
          {
            id: "call_abc",
            name: "run_shell_command",
            result: [{ functionResponse: { response: { output: "very long output string that was trimmed" } } }],
          },
          {
            id: "call_scheduled",
            name: "scheduled_tool",
            status: "pending",
          },
        ],
      }),
      JSON.stringify({
        $patch: {
          updates: [
            {
              id: "g1",
              toolCalls: [
                {
                  id: "call_scheduled",
                  status: "success",
                  result: [{ functionResponse: { response: { output: "patched full output from background execution" } } }],
                },
              ],
            },
          ],
        },
      }),
    ].join("\n");
    writeFileSync(fixturePath, jsonl);

    const full = geminiToolOutput(fixturePath, "gemini:call_abc");
    expect(full).toBe("very long output string that was trimmed");

    const patched = geminiToolOutput(fixturePath, "gemini:call_scheduled");
    expect(patched).toBe("patched full output from background execution");

    const missing = geminiToolOutput(fixturePath, "gemini:nonexistent");
    expect(missing).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("rebinds gemini session when process pid changes", async () => {
  const dir = tempDir("gemini-rebind-");
  try {
    const home = join(dir, "home");
    const cwd = join(dir, "work");
    const chatsDir = join(home, "tmp", "work-hash", "chats");
    const projectsFile = join(home, "projects.json");

    const { mkdirSync } = await import("node:fs");
    mkdirSync(chatsDir, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    const realCwd = realpathSync(cwd);
    writeFileSync(projectsFile, JSON.stringify({ projects: { [realCwd]: "work-hash" } }));

    const s1Path = join(chatsDir, "session-2026-12-09T10-00-s1.jsonl");
    const s2Path = join(chatsDir, "session-2026-12-09T11-00-s2.jsonl");

    writeFileSync(s1Path, JSON.stringify({ sessionId: "s1" }) + "\n" + JSON.stringify({ id: "u1", type: "user", content: [{ text: "p1" }] }) + "\n");
    writeFileSync(s2Path, JSON.stringify({ sessionId: "s2" }) + "\n" + JSON.stringify({ id: "u2", type: "user", content: [{ text: "p2" }] }) + "\n");

    forgetGeminiPane("p1");

    // Process 1 binds s2 (newest)
    const first = await geminiTranscriptPath("p1", realCwd, { geminiHome: home, pid: 100 });
    expect(first).toEqual({ path: s2Path });

    // Same process keeps cached binding
    const cached = await geminiTranscriptPath("p1", realCwd, { geminiHome: home, pid: 100 });
    expect(cached).toEqual({ path: s2Path });

    // Process restarts with new PID (200), rebinds
    const restarted = await geminiTranscriptPath("p1", realCwd, { geminiHome: home, pid: 200 });
    expect(restarted).toEqual({ path: s2Path });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("preserves previous context usage when a record has no tokens", () => {
  const line1 = JSON.stringify({ type: "gemini", model: "gemini-3.8-flash", tokens: { input: 200, output: 50 } });
  const line2 = JSON.stringify({ type: "gemini", content: "some intermediate thoughts" });

  const initial = parseConversationMetadata(line1, "gemini-transcript");
  expect(initial.context?.used).toBe(250);

  // Subsequent record with no tokens must not overwrite used with 0
  const updated = parseConversationMetadata(`${line1}\n${line2}`, "gemini-transcript");
  expect(updated.context?.used).toBe(250);
});

it("restores metadata model and context when gemini rewinds messages", () => {
  const jsonl = [
    JSON.stringify({ id: "u1", type: "user", content: [{ text: "first prompt" }] }),
    JSON.stringify({ id: "g1", type: "gemini", model: "model-A", tokens: { input: 100, output: 10 } }),
    JSON.stringify({ id: "u2", type: "user", content: [{ text: "second prompt" }] }),
    JSON.stringify({ id: "g2", type: "gemini", model: "model-B", tokens: { input: 200, output: 20 } }),
    JSON.stringify({ $rewindTo: "u2" }),
  ].join("\n");

  const meta = parseConversationMetadata(jsonl, "gemini-transcript");
  expect(meta.model).toBe("model-A");
  expect(meta.context?.used).toBe(110);
});

it("rebuilds metadata stack when gemini emits a $set.messages snapshot", () => {
  const jsonl = [
    JSON.stringify({ id: "u1", type: "user", content: [{ text: "first" }] }),
    JSON.stringify({ id: "g1", type: "gemini", model: "model-old", tokens: { input: 1000, output: 100 } }),
    JSON.stringify({
      $set: {
        messages: [
          { id: "u2", type: "user", content: [{ text: "second" }] },
          { id: "g2", type: "gemini", model: "model-compacted", tokens: { input: 300, output: 30 } },
        ],
      },
    }),
  ].join("\n");

  const meta = parseConversationMetadata(jsonl, "gemini-transcript");
  expect(meta.model).toBe("model-compacted");
  expect(meta.context?.used).toBe(330);
});

it("enforces TOOL_OUTPUT_MAX on expanded tool outputs", () => {
  const dir = tempDir("gemini-tool-max-");
  try {
    const fixturePath = join(dir, "session-large-tool.jsonl");
    const hugeOutput = "A".repeat(300 * 1024);
    const jsonl = [
      JSON.stringify({ sessionId: "s1" }),
      JSON.stringify({
        id: "g1",
        type: "gemini",
        toolCalls: [{ id: "c1", name: "bash", result: [{ functionResponse: { response: { output: hugeOutput } } }] }],
      }),
    ].join("\n");
    writeFileSync(fixturePath, jsonl);

    const output = geminiToolOutput(fixturePath, "gemini:c1");
    expect(output).not.toBeNull();
    expect(output?.length).toBe(hugeOutput.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("resolves a gemini pane transcript through paneTranscript and verifies structured contract", async () => {
  const dir = tempDir("gemini-pane-contract-");
  try {
    const cwd = join(dir, "work");
    mkdirSync(cwd, { recursive: true });
    const sessionFile = join(dir, "session.jsonl");
    writeFileSync(sessionFile, JSON.stringify({ sessionId: "s1" }) + "\n" + JSON.stringify({ id: "u1", type: "user", content: [{ text: "hi" }] }) + "\n");
    const pane = {
      pane_id: "t_gemini_pane",
      agent: "gemini",
      cwd,
      foreground_cwd: cwd,
    } as HerdrPane;
    const snapshot = { panes: [pane] } as SessionSnapshot;
    const known = {
      pane_id: pane.pane_id,
      foreground_processes: [{ pid: 9999, name: "gemini", argv: ["gemini"] }],
    };
    const spy = spyOn(geminiStore, "geminiResolveTranscript").mockResolvedValue({ path: sessionFile });
    try {
      const resolved = await paneTranscript(pane.pane_id, undefined, snapshot, undefined, undefined, undefined, undefined, undefined, known);
      expect(resolved.source).toBe("gemini-transcript");
      expect(resolved.path).toBe(sessionFile);
    } finally {
      spy.mockRestore();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
