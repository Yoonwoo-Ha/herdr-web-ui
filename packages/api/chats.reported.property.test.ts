/** Of a conversation that some Claude in a pane told herdr of, whether the chat shows it: by who wrote its last words, with real records and a stand-in for the runtime and the screen (fast-check). */
import { afterAll, beforeAll, expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

const NAMES = ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR"], before = NAMES.map((name) => process.env[name]);
let root = "", count = 0;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "reported-")));
  process.env["HOME"] = process.env["USERPROFILE"] = root;
  process.env["CLAUDE_CONFIG_DIR"] = join(root, ".claude");
  mkdirSync(join(root, ".claude", "projects", "-work"), { recursive: true });
});
afterAll(() => {
  for (const [at, name] of NAMES.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
  rmSync(root, { recursive: true, force: true });
});

const long = "x".repeat(70_000), says = fc.record({ type: fc.constantFrom("user", "assistant"), entrypoint: fc.constantFrom("cli", "claude-vscode", "sdk-cli", "sdk-ts"), text: fc.constantFrom("Name this session", "x".repeat(300), long) });
/** What Claude writes between them says nothing of who talks there. */
const notes = fc.record({ type: fc.constantFrom("last-prompt", "ai-title") });
/** Somebody looks once so much of a line is there, unless it comes at once, and maybe once it is there. The terminal shows what was said then, or a long output, and its agent may be at work, in the turn of before or a new one. */
const grows = <Line>(line: fc.Arbitrary<Line>) => fc.record({ line, part: fc.option(fc.double({ min: 0, max: 1, noNaN: true })), then: fc.boolean(), shows: fc.constantFrom("its words", "a long output"), status: fc.constantFrom("idle", "working", "working", "unknown"), turns: fc.boolean() });

const rule = "─".repeat(60), box = [rule, "❯ ", rule, "  ? for shortcuts"], filled = [...Array.from({ length: 60 }, (_, at) => `row ${at} of a long output that nobody wrote down yet`), ...box].join("\n");

const plain = { part: null, then: true, shows: "a long output", status: "idle", turns: false } as const, begins = { type: "user", entrypoint: "cli", text: "Go on" } as const, fed = { type: "user", entrypoint: "sdk-cli", text: "Name this session" } as const;

it("shows a conversation that herdr was told of while a person has the last word in it, and not while `claude -p` or the SDK has, however its record grew between two looks, to whoever knew it before as to whoever begins now (#3264)", async () => {
  await fc.assert(fc.asyncProperty(grows(says), fc.array(grows(fc.oneof({ weight: 4, arbitrary: says }, { weight: 1, arbitrary: notes })), { maxLength: 6 }), async (first, more) => {
    const id = `${(++count).toString(16).padStart(8, "0")}-4b5c-4d6e-8f70-81a2b3c4d5e6`, path = join(root, ".claude", "projects", "-work", `${id}.jsonl`);
    const now = { terminal: filled, status: "idle", turn: 1 }, said: string[] = [], runtime = {
      kind: "herdr", history: async () => now.terminal, state: async () => ({ agent: "claude", status: now.status, mark: `${now.turn}`, since: 1 }),
      // a sandbox hides the pane's own Claude
      running: async () => ({ folder: "/work", processes: [{ pid: 7, argv: ["bash", "/opt/sandbox/claude-wrapped"] }], session: id, report: { agent: "claude", source: "herdr:claude", kind: "id", value: id } }),
    } as unknown as Runtime, chats = new Chats(runtime);
    let by = "";
    const looks = async (): Promise<void> => { if (by) expect(await Promise.all([chats, new Chats(runtime)].map(async (look) => (await look.read("p", { once: true })).from))).toEqual(Array(2).fill(by.startsWith("sdk") ? "screen" : "record")); };
    for (const [n, { line, part, then, shows, status, turns }] of [first, ...more].entries()) {
      const { type } = line, words = "text" in line ? `Part ${n} of talk ${count}: ${line.text}` : undefined;
      const text = `${JSON.stringify({ type, uuid: `${id}-${n}`, sessionId: id, cwd: "/work", timestamp: "2026-12-30T10:00:00.000Z", ..."text" in line && { entrypoint: line.entrypoint, message: { role: type, content: [{ type: "text", text: words }] } } })}\n`, cut = Math.floor((part ?? 1) * text.length);
      if (words !== undefined) said.push(`${type === "user" ? "❯" : "●"} ${words.slice(0, 300)}`, "");
      Object.assign(now, { status, turn: now.turn + Number(turns), terminal: shows === "its words" ? [...said.slice(-8), ...box].join("\n") : filled });
      appendFileSync(path, text.slice(0, cut));
      if (cut < text.length) await looks();
      appendFileSync(path, text.slice(cut));
      if ("entrypoint" in line) by = line.entrypoint;
      if (then) await looks();
    }
    await looks();
  }), { numRuns: 25, examples: [
    [{ ...plain, line: fed }, []],
    // at one look a program's line is half there, and behind a long one stands what says nothing of who talks
    [{ ...plain, line: begins }, [{ ...plain, line: fed, part: 0.5 }]],
    [{ ...plain, line: { type: "assistant", entrypoint: "sdk-cli", text: long }, then: false }, [{ ...plain, line: { type: "last-prompt" } }]],
    // its words are still on the screen as a program goes on with it; and it is at work, so that nothing on the screen says anything
    [{ ...plain, line: begins, shows: "its words" }, [{ ...plain, line: fed, shows: "its words" }]], [{ ...plain, line: begins, shows: "its words", status: "working" }, [{ ...plain, line: fed, status: "working" }]],
  ] });
});
