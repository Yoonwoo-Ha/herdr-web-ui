/** What Claude runs by what the chat tells, read afresh and by a page that follows, with real records and stand-ins for the runtime and the screen (fast-check). */
import { afterAll, beforeAll, expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Runs } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

const NAMES = ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR"], before = NAMES.map((name) => process.env[name]);
let root = "", count = 0;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "runs-")));
  process.env["HOME"] = process.env["USERPROFILE"] = root;
  process.env["CLAUDE_CONFIG_DIR"] = join(root, ".claude");
  mkdirSync(join(root, ".claude", "projects", "-shop"), { recursive: true });
});
afterAll(() => {
  for (const [at, name] of NAMES.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
  rmSync(root, { recursive: true, force: true });
});

const model = fc.constantFrom("claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5[1m]", "vendor/model-3"), effort = fc.constantFrom("low", "medium", "xhigh");
const happens = fc.oneof(
  { weight: 2, arbitrary: fc.record({ what: fc.constant("answers" as const), model, effort: fc.option(effort) }) },
  { weight: 1, arbitrary: fc.record({ what: fc.constant("/model" as const), model, effort: fc.option(effort) }) },
  { weight: 1, arbitrary: fc.record({ what: fc.constant("/effort" as const), effort }) },
  // so many commands for the shell, each with so many letters of output: more than a page has, or than is read at once
  { weight: 3, arbitrary: fc.record({ what: fc.constant("!" as const), times: fc.constantFrom(1, 3, 45), letters: fc.constantFrom(10, 7_000, 90_000) }) },
);

it("tells the model and the effort that Claude was set to or answered with last, however much of the shell's came since (#2319)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(happens, { maxLength: 7 }), async (all) => {
    const id = `${(++count).toString(16).padStart(8, "0")}-4b5c-4d6e-8f70-81a2b3c4d5e6`, path = join(root, ".claude", "projects", "-shop", `${id}.jsonl`);
    let lines = 0;
    const write = (type: string, content: unknown, more: object = {}): void => {
      appendFileSync(path, `${JSON.stringify({ parentUuid: lines ? `${id}-${lines}` : null, uuid: `${id}-${++lines}`, type, sessionId: id, cwd: "/shop", timestamp: "2026-12-30T10:00:00.000Z", message: { role: type, content }, ...more })}\n`);
    };
    const answers = (model: string, effort: string | null): void => write("assistant", [], { effort, message: { role: "assistant", model, stop_reason: "end_turn", content: [{ type: "text", text: "Done" }], usage: { input_tokens: 5, output_tokens: 5 } } });
    const ran = (command: string, words: string): void => { write("user", `<command-name>/${command}</command-name>\n<command-message>${command}</command-message>\n<command-args></command-args>`); write("user", `<local-command-stdout>${words}</local-command-stdout>`); };
    // what stood there as it began says which model it had then, and stays in sight
    const screen = async (): Promise<string> => " ▐▛███▛█   Claude Code v2.1.357\n▝▜██████▀  Opus 5.5 with high effort · Claude Max\n  ▘▘ ▝▝    /shop\n\n";
    const runtime = {
      kind: "herdr", history: screen, screen, state: async () => ({ agent: "claude", status: "idle", mark: "1", since: 1 }),
      running: async () => ({ folder: "/shop", processes: [], session: null, held: async () => path }),
    } as unknown as Runtime, follows = new Chats(runtime);
    write("user", "go", { promptSource: "typed", permissionMode: "default" });
    answers("claude-opus-5-5", "high");
    let now: { model: string; effort: string | null } = { model: "claude-opus-5-5", effort: "high" }, page = await follows.read("p"), runs: Runs | undefined = page.runs;
    for (const one of all) {
      if (one.what === "!") for (let n = 0; n < one.times; n++) { write("user", `<bash-input>cat log-${n}</bash-input>`); write("user", `<bash-stdout>${"a word ".repeat(one.letters / 7)}</bash-stdout><bash-stderr></bash-stderr>`); }
      else if (one.what === "/effort") { ran("effort", `Set effort level to ${one.effort} (saved as your default)`); now = { ...now, effort: one.effort }; }
      else if (one.what === "/model") { ran("model", `Set model to \`${one.model}\`${one.effort ? ` with \`${one.effort}\` effort` : ""} and saved as your default for new sessions`); now = { model: one.model, effort: one.effort ?? now.effort }; }
      else { write("user", "go on", { promptSource: "typed", permissionMode: "default" }); answers(one.model, one.effort); now = one; }
      const next = await follows.read("p", { conversation: page.conversation!, after: page.after! });
      [page, runs] = [next, next.fresh ? next.runs : { ...runs, ...next.runs }];
      const told = (runs: Runs | undefined) => ({ model: runs?.model?.id, effort: runs?.effort ?? null }), wanted = { model: now.model, effort: now.effort };
      for (const seen of [runs, (await new Chats(runtime).read("p", { once: true })).runs, await follows.runs("p")]) expect([one.what, told(seen)]).toEqual([one.what, wanted]);
    }
  }), { numRuns: 25, examples: [
    [[{ what: "/model", model: "claude-sonnet-5-6", effort: null }, { what: "!", times: 45, letters: 7_000 }]], [[{ what: "/effort", effort: "low" }, { what: "!", times: 45, letters: 90_000 }]],
    [[{ what: "/effort", effort: "low" }, { what: "!", times: 45, letters: 7_000 }, { what: "/model", model: "claude-sonnet-5-6", effort: null }]],
    [[{ what: "!", times: 45, letters: 7_000 }, { what: "/model", model: "claude-sonnet-5-6", effort: "low" }, { what: "!", times: 45, letters: 7_000 }]],
  ] });
}, 60_000);
