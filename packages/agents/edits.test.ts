import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Entry } from "../wire/v1.ts";
import { agentOf } from "./index.ts";
import { summaryOf } from "./summary.ts";
import type { Json } from "./jsonl.ts";

const folder = mkdtempSync(join(tmpdir(), "edits-"));
afterAll(() => rmSync(folder, { recursive: true }));

const claude = (message: Json, more: Json = {}): Json => ({ type: message["role"], message, ...more });
const codex = (payload: Json): Json => ({ type: "event_msg", payload });
const pi = (message: Json): Json => ({ type: "message", message });
const grok = (update: Json): Json => ({ params: { update } });

/** How each program writes down that it made a file and changed one, another in vain, and that its turn is over. Three of them also tell of a file that moved and one that was deleted. */
const RECORDS: Record<string, Json[]> = {
  claude: [
    claude({ role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "1", name: "Write", input: { file_path: "/shop/a.ts" } }] }),
    claude({ role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: "" }] }, { toolUseResult: { type: "create", filePath: "/shop/a.ts", content: "a\nnew\nfile\n", structuredPatch: [] } }),
    claude({ role: "user", content: [{ type: "tool_result", tool_use_id: "2", content: "", is_error: true }] }, { toolUseResult: "Error: no" }),
    claude({ role: "user", content: [{ type: "tool_result", tool_use_id: "3", content: "" }] }, { toolUseResult: { filePath: "/shop/b.ts", oldString: "a", newString: "b", structuredPatch: [{ oldStart: 2, oldLines: 2, newStart: 2, newLines: 3, lines: [" above", "-a", "+b", "+c", "\\ No newline at end of file"] }] } }),
    claude({ role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Done" }] }),
  ],
  codex: [
    codex({ type: "item_completed", item: { type: "FileChange", id: "1", status: "completed", changes: { "/shop/a.ts": { type: "add", content: "a\nnew\nfile\n" }, "/shop/b.ts": { type: "update", unified_diff: "@@ -2,2 +2,3 @@\n above\n-a\n+b\n+c\n\\ No newline at end of file\n", move_path: null }, "/shop/old.ts": { type: "update", move_path: "/shop/c.ts" }, "/shop/gone.ts": { type: "delete", content: "one\ntwo" } } } }),
    codex({ type: "item_completed", item: { type: "FileChange", id: "2", status: "failed", changes: { "/shop/not.ts": { type: "add", content: "" } } } }),
    codex({ type: "task_complete" }),
  ],
  omo: [
    pi({ role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "1", name: "write", arguments: { path: "/shop/a.ts" } }, { type: "toolCall", id: "4", name: "edit", arguments: { path: "/shop/b.ts" } }, { type: "toolCall", id: "2", name: "write", arguments: { path: "/shop/not.ts" } }] }),
    pi({ role: "toolResult", toolCallId: "1", toolName: "write", content: [], details: { operation: "add", patch: "" } }),
    pi({ role: "toolResult", toolCallId: "3", toolName: "apply_patch", content: [], details: { result: { details: { appliedOperations: [{ preview: { filePath: "/shop/old.ts", movePath: "/shop/c.ts", operation: "update" } }, { preview: { filePath: "/shop/gone.ts", operation: "delete" } }] } } } }),
    pi({ role: "toolResult", toolCallId: "4", toolName: "edit", content: [], details: { diff: "" } }),
    pi({ role: "toolResult", toolCallId: "2", toolName: "write", content: [], isError: true }),
    pi({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done" }] }),
  ],
  omp: [
    // into an archive
    pi({ role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "1", name: "write", arguments: { path: "/shop/b.ts:not.ts" } }] }),
    pi({ role: "toolResult", toolCallId: "1", toolName: "write", content: [], details: { resolvedPath: "/shop/b.ts" } }),
    pi({ role: "toolResult", toolCallId: "2", toolName: "edit", content: [], details: { perFileResults: [{ path: "/shop/a.ts", op: "create" }, { path: "/shop/gone.ts", op: "delete" }, { path: "/shop/not.ts", isError: true }] } }),
    pi({ role: "toolResult", toolCallId: "3", toolName: "edit", content: [], details: { op: "update", sourcePath: "/shop/old.ts", path: "/shop/c.ts", move: "/shop/c.ts" } }),
    pi({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done" }] }),
  ],
  grok: [
    ...["/shop/a.ts", "/shop/not.ts", "/shop/b.ts"].flatMap((file_path) => [
      grok({ sessionUpdate: "tool_call", toolCallId: file_path, title: "Edit", rawInput: { file_path }, _meta: { "x.ai/tool": { name: "search_replace" } } }),
      grok({ sessionUpdate: "tool_call_update", toolCallId: file_path, status: file_path.includes("not") ? "failed" : "completed", content: [{ type: "diff", path: file_path, oldText: "" }],
        // it was there, and empty
        ...file_path.includes("b.ts") && { rawOutput: { EditsApplied: { tool_output_for_prompt: "The file /shop/b.ts has been updated." } } } }),
    ]),
    // the same id once more, for something else
    grok({ sessionUpdate: "tool_call_update", toolCallId: "/shop/not.ts", status: "completed" }),
    grok({ sessionUpdate: "turn_completed", stop_reason: "end_turn" }),
  ],
};

it.each(Object.entries(RECORDS))("tells which files a turn of %s changed", async (id, told) => {
  const file = join(folder, `${id}.jsonl`);
  writeFileSync(file, told.map((line) => `${JSON.stringify({ timestamp: "2026-12-24T10:00:00Z", ...line })}\n`).join(""));
  const moves = JSON.stringify(told).includes("old.ts"), { changed, added, deleted, lines } = (await agentOf(id)!.records!.read(file, { files: true }))!.entries.at(-1) as Extract<Entry, { type: "files" }>;
  // of a file that moved no record tells how much of it is the same
  const [a, b] = [{ added: 3, removed: 0 }, { added: 2, removed: 1 }];
  expect<unknown>(lines && Object.fromEntries(changed.map((path, i) => [path, lines[i]]))).toEqual(({ claude: { "/shop/a.ts": a, "/shop/b.ts": b }, codex: { "/shop/a.ts": a, "/shop/b.ts": b, "/shop/old.ts": null, "/shop/c.ts": null, "/shop/gone.ts": { added: 0, removed: 2 } } } as Record<string, unknown>)[id]);
  expect({ changed: changed.sort(), added, deleted: deleted?.sort() }).toEqual(moves ? { changed: ["/shop/a.ts", "/shop/b.ts", "/shop/c.ts", "/shop/gone.ts", "/shop/old.ts"], added: ["/shop/a.ts", "/shop/c.ts"], deleted: ["/shop/gone.ts", "/shop/old.ts"] }
    : { changed: ["/shop/a.ts", "/shop/b.ts"], added: ["/shop/a.ts"], deleted: undefined });
});

it("reads a patch of Codex out of the script it stands in", async () => {
  const file = join(folder, "scripts.jsonl"), patch = '*** Begin Patch\n*** Update File: a.ts\n@@\n-say("a")\n+say(`b`)\n*** End Patch';
  const scripts = [patch, `const r = await tools.apply_patch(${JSON.stringify(patch)});\ntext(r);`, `const p = \`${patch.replace(/`/g, "\\`")}\`;\nawait tools.apply_patch(p);`];
  writeFileSync(file, scripts.map((input, i) => `${JSON.stringify({ type: "response_item", timestamp: "2026-12-24T03:00:00.000Z", payload: { type: "custom_tool_call", call_id: `${i}`, name: "exec", input } })}\n`).join(""));
  const { records } = agentOf("codex")!, { entries } = (await records!.read(file))!;
  expect(await Promise.all(entries.map(async ({ id }) => (await records!.detail(file, id))?.given))).toEqual(scripts.map(() => ({ path: "a.ts", patch })));
  // it is no command, whatever it was given to
  expect(entries).toMatchObject(scripts.map(() => ({ name: "apply_patch", summary: "a.ts" })));
});

it("tells a patch that the shell of Codex was given as one, and a command that does more as a command", async () => {
  const file = join(folder, "shell.jsonl"), patch = "*** Begin Patch\n*** Update File: a.ts\n@@\n-one\n+PATCH\n*** Add File: b.ts\n+two\n*** End Patch", put = `apply_patch <<'PATCH'\n${patch}\nPATCH`;
  const commands = [put, `${put}\n`, `cd web && ${put.replaceAll("'", '"')}`, `${put} && bun test`, `cat <<'PATCH'\n${patch}\nPATCH`];
  writeFileSync(file, commands.map((cmd, i) => `${JSON.stringify({ type: "response_item", timestamp: "2026-12-24T03:00:00.000Z", payload: { type: "function_call", call_id: `${i}`, name: "exec_command", arguments: JSON.stringify({ cmd, workdir: "/shop" }) } })}\n`).join(""));
  const { records } = agentOf("codex")!, { entries } = (await records!.read(file))!;
  expect(await Promise.all(entries.map(async (entry) => [entry.type === "tool" && entry.name, entry.type === "tool" && entry.summary, (await records!.detail(file, entry.id))?.given]))).toEqual([
    ...["a.ts, b.ts", "a.ts, b.ts", "web/a.ts, web/b.ts"].map((path) => ["apply_patch", path, { path, patch: path.startsWith("web/") ? patch.replaceAll(" File: ", " File: web/") : patch, workdir: "/shop" }]),
    ...commands.slice(3).map((command) => ["exec_command", command.split("\n")[0], { command, workdir: "/shop" }]),
  ]);
});

it("leaves the signs of a raw patch as they are, and tells a script that does more than its patch", async () => {
  const file = join(folder, "raw.jsonl"), patch = "*** Begin Patch\n*** Update File: a.ts\n@@\n-/\\d/\n+/\\w/\n*** End Patch";
  const scripts = [`await tools.apply_patch(String.raw\`${patch}\`);`, `await tools["apply_patch"](${JSON.stringify(patch)});\nawait tools["exec_command"]({ cmd: "npm test" });`];
  writeFileSync(file, scripts.map((input, i) => `${JSON.stringify({ type: "response_item", timestamp: "2026-12-24T03:00:00.000Z", payload: { type: "custom_tool_call", call_id: `${i}`, name: "exec", input } })}\n`).join(""));
  const { records } = agentOf("codex")!, { entries } = (await records!.read(file))!, given = await Promise.all(entries.map(async ({ id }) => (await records!.detail(file, id))?.given));
  expect(given).toEqual([{ path: "a.ts", patch }, { path: "a.ts", patch }, { command: "npm test", script: expect.stringContaining("npm test") }]);
  expect(entries).toMatchObject([{ name: "apply_patch" }, { name: "apply_patch", summary: "a.ts" }, { name: "exec", summary: "npm test" }]);
});

it("tells by the words of Codex whether the patch in a script went in, and whether a person let one", async () => {
  const file = join(folder, "answers.jsonl"), patch = "*** Begin Patch\n*** Update File: a.ts\n@@\n-one\n+two\n*** End Patch", script = `await tools.apply_patch(${JSON.stringify(patch)});\nawait tools.exec_command({ cmd: "npm test" });`;
  const calls = [[script, "Script completed\nWall time 0.4 seconds\nOutput:\nok"], [script, "Script failed\nWall time 0.1 seconds\nOutput:\napply_patch verification failed: no such line"], [script, "Script failed\nWall time 0.1 seconds\nOutput:\nno npm"], [patch, "patch rejected by user"], [patch, "aborted by user after 3.2s"]] as const;
  writeFileSync(file, calls.flatMap(([input, output], i) => [{ type: "custom_tool_call", call_id: `${i}`, name: input === patch ? "apply_patch" : "exec", input }, { type: "custom_tool_call_output", call_id: `${i}`, output }]).map((payload) => `${JSON.stringify({ type: "response_item", timestamp: "2026-12-24T03:00:00.000Z", payload })}\n`).join(""));
  const { records } = agentOf("codex")!, { entries } = (await records!.read(file))!;
  expect(entries.map((entry) => entry.type === "tool" && [entry.name, entry.ok])).toEqual([["apply_patch", true], ["exec", true], ["apply_patch", false], ["exec", false], ["apply_patch", true], ["exec", false], ["apply_patch", false], ["apply_patch", false]]);
  // what the script printed belongs to what it ran
  expect(await Promise.all(entries.slice(0, 2).map(async ({ id }) => (await records!.detail(file, id))?.answer))).toEqual(["", "ok"]);
});

it("knows the shells of Codex by the program they are given, or by the patch", async () => {
  const file = join(folder, "shells.jsonl"), patch = "*** Begin Patch\n*** Delete File: a.ts\n*** End Patch";
  const calls = [["shell_command", { command: "bun test" }], ["shell_command", { command: `apply_patch <<'EOF'\n${patch}\nEOF` }], ["shell", { command: ["bash", "-lc", "bun test | tail"] }], ["shell", { command: ["git", "status"] }], ["shell", { command: ["apply_patch", patch] }]] as const;
  writeFileSync(file, calls.map(([name, given], i) => `${JSON.stringify({ type: "response_item", timestamp: "2026-12-24T03:00:00.000Z", payload: { type: "function_call", call_id: `${i}`, name, arguments: JSON.stringify(given) } })}\n`).join(""));
  expect((await agentOf("codex")!.records!.read(file))!.entries.map((entry) => entry.type === "tool" && [entry.name, entry.summary])).toEqual([["shell_command", "bun test"], ["apply_patch", "a.ts"], ["shell", "bun test | tail"], ["shell", "git status"], ["apply_patch", "a.ts"]]);
});

it("sums a patch of other agents up by its files", () => {
  const patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-one\n+two\n*** Add File: src/b.ts\n+two\n*** End Patch", sum = (name: string, input: Json): string => summaryOf({ name, input });
  expect([sum("patch", { patchText: patch }), sum("apply_patch", { input: patch }), sum("patch", { mode: "patch", patch })]).toEqual(["src/a.ts, src/b.ts", "src/a.ts, src/b.ts", "src/a.ts, src/b.ts"]);
  // Oh My Pi says before it what it is for, and the same file may come twice
  expect(sum("edit", { description: "Fixing the total in cart.ts", input: "[src/cart.ts#ab12]\nreplace 3..4:\n+x\n[src/cart.ts#ab12]\nreplace 9..9:\n+y\n[my files/b.ts#0f]\nreplace 1..1:\n+z" })).toBe("src/cart.ts, my files/b.ts");
  expect(sum("edit", { description: "Fixing the total", input: "nothing that names a file" })).toBe("Fixing the total");
});

it("gives no numbers where a turn is too long to be read from its beginning", async () => {
  const edit = (line: number): Json => claude({ role: "user", content: [{ type: "tool_result", tool_use_id: `${line}`, content: "" }] }, { toolUseResult: { filePath: "/shop/a.ts", structuredPatch: [{ newStart: line, lines: [`+${line}`] }] } });
  // what a command printed, a megabyte at a time, and then more words than a page has
  // as it stood right before the last edit, but maybe not before the turn
  const same = claude({ role: "user", content: [{ type: "tool_result", tool_use_id: "3", content: "" }] }, { toolUseResult: { type: "update", filePath: "/shop/b.ts", originalFile: "b\n", content: "b\n", structuredPatch: [] } });
  const turn = (times: number): Json[] => [claude({ role: "user", content: "Go on" }), edit(1), ...Array.from({ length: times }, () => claude({ role: "user", content: [{ type: "tool_result", tool_use_id: "0", content: "x".repeat(1_048_576) }] })), edit(2), same,
    ...Array.from({ length: 300 }, (_, i) => claude({ role: "assistant", stop_reason: "tool_use", content: [{ type: "text", text: `Step ${i}` }] })), claude({ role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Done" }] })];
  const filesAfter = async (times: number): Promise<Entry | undefined> => {
    const file = join(folder, `long-${times}.jsonl`);
    writeFileSync(file, turn(times).map((line) => `${JSON.stringify({ timestamp: "2026-12-24T10:00:00Z", ...line })}\n`).join(""));
    return (await agentOf("claude")!.records!.read(file, { files: true }))!.entries.at(-1);
  };
  expect(await filesAfter(3)).toMatchObject({ type: "files", changed: ["/shop/a.ts"], lines: [{ added: 2, removed: 0 }] });
  expect(await filesAfter(20)).toEqual({ type: "files", id: expect.any(String), at: expect.any(Number), changed: ["/shop/a.ts", "/shop/b.ts"] });
});

it("tells no file that a turn left as it found it, and one of which nobody knows what an edit did", async () => {
  const file = join(folder, "undone.jsonl"), patch = (filePath: string, ...lines: string[]): Json => claude({ role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: "" }] }, { toolUseResult: { filePath, structuredPatch: [{ newStart: 1, lines }] } });
  const ends = claude({ role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Done" }] }), asks = claude({ role: "user", content: "Go on" });
  const filesOf = async (...told: Json[]): Promise<Entry[]> => {
    writeFileSync(file, [asks, ...told, ends].map((line) => `${JSON.stringify({ timestamp: "2026-12-24T10:00:00Z", ...line })}\n`).join(""));
    return (await agentOf("claude")!.records!.read(file, { files: true }))!.entries.filter(({ type }) => type === "files");
  };
  const tried = patch("/shop/tried.ts", "-a", "+b"), undone = patch("/shop/tried.ts", "-b", "+a"), kept = patch("/shop/kept.ts", "-a", "+b");
  expect(await filesOf(tried, undone)).toEqual([]);
  expect(await filesOf(tried, kept, undone)).toMatchObject([{ changed: ["/shop/kept.ts"], lines: [{ added: 1, removed: 1 }] }]);
  // a turn that ends between the two has changed it, and so has the next one
  expect(await filesOf(tried, ends, asks, undone)).toMatchObject([{ changed: ["/shop/tried.ts"] }, { changed: ["/shop/tried.ts"] }]);
  // Claude Code writes a tab as two spaces, so of tabs that became spaces a patch shows none
  const spaced = patch("/shop/tabs.ts", "-  a", "+  a");
  expect(await filesOf(spaced)).toMatchObject([{ changed: ["/shop/tabs.ts"] }]);
  expect(await filesOf(spaced, spaced)).toMatchObject([{ changed: ["/shop/tabs.ts"] }]);
  // where the record has all that stood in it, that tells: also of tabs, of the end of the last line, and of the same words written once more
  const told = (type: string | undefined, filePath: string, originalFile: string, more: Json, ...lines: string[]): Json => claude({ role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: "" }] }, { toolUseResult: { type, filePath, originalFile, ...more, structuredPatch: lines.length > 0 ? [{ newStart: 1, lines }] : [] } });
  const swap = (originalFile: string, oldString: string, newString: string, replaceAll: boolean, ...lines: string[]): Json => told(undefined, "/shop/a.ts", originalFile, { oldString, newString, replaceAll }, ...lines), write = (originalFile: string, content: string, ...lines: string[]): Json => told("update", "/shop/a.ts", originalFile, { content }, ...lines);
  const linesOf = async (...edits: Json[]): Promise<unknown[]> => (await filesOf(...edits)).flatMap((entry) => entry.type === "files" ? entry.lines ?? [] : []), one = [{ added: 1, removed: 1 }];
  expect(await linesOf(swap("a\n", "a", "b", false, "-a", "+b"), swap("b\n", "b", "a", false, "-b", "+a"))).toEqual([]);
  expect(await linesOf(swap("a a\nc\n", "a", "b", true, "-a a", "+b b"), swap("b b\nc\n", "b", "a", true, "-b b", "+a a"))).toEqual([]);
  // a line that was put in and taken out, with its end
  expect(await linesOf(swap("a\nc\n", "a", "a\nlog()", false, " a", "+log()"), swap("a\nlog()\nc\n", "log()", "", false, " a", "-log()"))).toEqual([]);
  expect(await linesOf(write("a\n", "a\n"))).toEqual([]);
  expect(await linesOf(swap("\ta\n", "\ta", "  a", false, "-  a", "+  a"))).toEqual(one);
  expect(await linesOf(swap("\ta\n", "\ta", "b", false, "-  a", "+b"), swap("b\n", "b", "  a", false, "-b", "+  a"))).toEqual(one);
  expect(await linesOf(write("a\n", "b\n", "-a", "+b"), write("b\n", "a", "-b", "+a"))).toEqual(one);
  // of a file that is made anew what stood in it when it went tells the same
  const anew = async (content: string): Promise<unknown> => {
    writeFileSync(file, [...["delete", "add"].map((type, i) => codex({ type: "item_completed", item: { type: "FileChange", id: `${i}`, status: "completed", changes: { "/shop/a.ts": { type, content: i ? content : "a\n" } } } })), codex({ type: "task_complete" })].map((line) => `${JSON.stringify({ timestamp: "2026-12-24T10:00:00Z", ...line })}\n`).join(""));
    return (await agentOf("codex")!.records!.read(file, { files: true }))!.entries.flatMap((entry) => entry.type === "files" ? entry.lines : []);
  };
  expect([await anew("a\n"), await anew("a")]).toEqual([[], one]);
  // what it says that it took does not stand there: only the patch tells what it did
  expect(await linesOf(swap("“a”\n", '"a"', '"b"', false, "-“a”", "+“b”"))).toEqual(one);
});

it("tells no file of an edit that waits until somebody has looked at it, and the lines of a notebook", async () => {
  const file = join(folder, "held.jsonl"), result = (toolUseResult: Json): Json => claude({ role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: "" }] }, { toolUseResult });
  const told = [result({ filePath: "/shop/a.ts", staged: true, originalFile: "a\n", structuredPatch: [{ newStart: 1, lines: ["-a", "+b"] }] }), result({ notebook_path: "/shop/b.ipynb", original_file: "{\n}", updated_file: "{\n 1\n}" }), claude({ role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Done" }] })];
  writeFileSync(file, told.map((line) => `${JSON.stringify({ timestamp: "2026-12-24T10:00:00Z", ...line })}\n`).join(""));
  expect((await agentOf("claude")!.records!.read(file, { files: true }))!.entries.at(-1)).toMatchObject({ type: "files", changed: ["/shop/b.ipynb"], lines: [{ added: 1, removed: 0 }] });
});
