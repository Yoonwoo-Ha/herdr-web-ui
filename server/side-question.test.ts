import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { HerdrPane } from "../shared/protocol.ts";
import { captureAgentCommand } from "./agent-catalog-detect.ts";
import type { NativeTranscript } from "./conversation.ts";
import { agySummary, forkCopy, handleSideQuestionRequest, omoAnswer, startSideQuestions, type CommandRunner, type SideQuestionSources } from "./side-question.ts";

// the CLIs' real output for a forked side question (claude 2.1.330, codex 0.171.0, omo 5.1.90; home paths replaced)
const FIXTURES = join(import.meta.dir, "fixtures", "side-question");
const CLAUDE_SESSION = "5f3c1a2e-8b44-4d0e-9a51-2c8e6f0b1d77";
const CODEX_THREAD = "01a22f00-0000-7000-8000-000000000001";
// the thread codex 0.171.0 named for its copy in the recorded output
const CODEX_COPY = "01a22f09-a9bd-7360-b514-04bf1ee27dc7";

let root: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ovis-side-question-"));
  mkdirSync(join(root, "project"));
  await startSideQuestions(join(root, "side-questions.json"));
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** Every file under `dir` with its bytes' hash: what a run must leave as it found it. */
function snapshot(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (at: string): void => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else files[relative(dir, path)] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  };
  walk(dir);
  return files;
}

/**
 * Stand-ins for the CLIs, run by this Bun: each checks it was asked for a copy, keeps that copy where the real CLI
 * does (Claude's next to the session under the id it was given, Codex's as a rollout of the thread it names, OmO's in
 * the folder it was given), adds a follow-up to the copy, and prints the real CLI's recorded answer.
 */
type Call = { binary: string; args: string[]; cwd: string; stdin: string };
function standIns(): { runner: CommandRunner; calls: () => Call[] } {
  const bin = join(root, "bin");
  mkdirSync(bin);
  const log = join(root, "calls.jsonl");
  const head = `const fs = require("node:fs"), path = require("node:path"); const args = process.argv.slice(2);
const stdin = (() => { try { return fs.readFileSync(0, "utf8"); } catch { return ""; } })();
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ binary: path.basename(__filename, ".js"), args, cwd: process.cwd(), stdin }) + "\\n");
const has = (...want) => want.every((word) => args.includes(word)); const after = (flag) => args[args.indexOf(flag) + 1];`;
  writeFileSync(join(bin, "claude.js"), `${head}
if (!has("-p") || !stdin || process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY !== "1") process.exit(2);
const projects = path.join(process.env.CLAUDE_CONFIG_DIR, "projects");
const found = fs.readdirSync(projects).map((slug) => path.join(projects, slug, after("--resume") + ".jsonl")).find((file) => fs.existsSync(file));
if (!found) process.exit(3);
if (has("--fork-session")) fs.writeFileSync(path.join(path.dirname(found), after("--session-id") + ".jsonl"), fs.readFileSync(found));
else fs.appendFileSync(found, "{\\"type\\":\\"user\\"}\\n");
process.stdout.write(fs.readFileSync(${JSON.stringify(join(FIXTURES, "claude-2.1.330-fork.json"))}));`);
  writeFileSync(join(bin, "codex.js"), `${head}
const sessions = path.join(process.env.CODEX_HOME, "sessions");
const rollout = (id) => fs.readdirSync(sessions).map((name) => path.join(sessions, name)).find((file) => file.endsWith(id + ".jsonl"));
if (args[0] === "delete") { if (!has("--force")) process.exit(1); fs.rmSync(rollout(args.at(-1)), { force: true }); process.exit(0); }
if (!has("exec", "--json") || after("-s") !== "read-only") process.exit(2);
if (has("fork")) { if (!rollout(after("fork"))) process.exit(3); fs.writeFileSync(path.join(sessions, "rollout-2026-12-01T00-40-35-${CODEX_COPY}.jsonl"), "{}\\n"); }
else if (has("resume")) { const file = rollout(after("resume")); if (!file) process.exit(3); fs.appendFileSync(file, "{}\\n"); }
else process.exit(2);
process.stdout.write(fs.readFileSync(${JSON.stringify(join(FIXTURES, "codex-0.171.0-exec-fork.jsonl"))}));`);
  writeFileSync(join(bin, "omo.js"), `${head}
if (!has("-p", "--mode", "json")) process.exit(2);
if (has("--fork")) fs.writeFileSync(path.join(after("--session-dir"), "2026-12-01T00-40-35-755Z_01a22f0b-daab-7bb2-a015-0a3ddaac7e2e.jsonl"), fs.readFileSync(after("--fork")));
else if (has("--session")) fs.appendFileSync(after("--session"), "{}\\n");
else process.exit(2);
process.stdout.write(fs.readFileSync(${JSON.stringify(join(FIXTURES, "omo-5.1.90-fork.jsonl"))}));`);
  writeFileSync(join(bin, "silent.js"), `${head}`);
  const runner: CommandRunner = (executable, args, options) => captureAgentCommand(process.execPath, [join(bin, `${executable}.js`), ...args], options);
  const calls = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Call) : [];
  return { runner, calls };
}

const PANE = { pane_id: "w1:p1", agent_status: "working" } as HerdrPane;

function sources(transcript: NativeTranscript | null, runner: CommandRunner, over: Partial<SideQuestionSources> = {}): SideQuestionSources {
  return {
    pane: async () => ({ pane: PANE, cwd: join(root, "project") }),
    transcript: async () => transcript,
    terminal: { prompt: async () => { throw new Error("a fork types nothing into the terminal"); } },
    locate: async (binary) => ({ executable: binary }),
    runner,
    scratchRoot: join(root, "scratch"),
    ...over,
  };
}

type Answer = { status: number; body: Record<string, unknown> };
async function post(from: SideQuestionSources, path: string, body: unknown): Promise<Answer> {
  const request = new Request(`http://localhost${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const response = await handleSideQuestionRequest(request, path, from);
  if (!response) throw new Error("not answered");
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}
const ask = (from: SideQuestionSources, body: unknown = { pane_id: "w1:p1", question: "is the retry test flaky?" }): Promise<Answer> => post(from, "/api/pane/side-question", body);
const follow = (from: SideQuestionSources, thread: unknown, question = "and which line?"): Promise<Answer> => ask(from, { pane_id: "w1:p1", question, thread });
const close = (from: SideQuestionSources, thread: unknown): Promise<Answer> => post(from, "/api/pane/side-question/close", { thread });
const listed = (): unknown[] => existsSync(join(root, "side-questions.json")) ? JSON.parse(readFileSync(join(root, "side-questions.json"), "utf8")) as unknown[] : [];

const CLAUDE_ANSWER = "Yes, it's flaky—it throws an error 6% of the time due to the `Math.random()` check.";
const CODEX_ANSWER = "Yes—`retry.test.ts` fails whenever `Math.random()` exceeds `0.94`, so it has a 6% chance of failing on each run.";
const OMO_ANSWER = "Yes, it's flaky: `Math.random()` makes the test throw an error ~6% of the time, so it fails nondeterministically.";

describe("POST /api/pane/side-question on a copy of the conversation", () => {
  it("asks Claude Code in a copy under a new id in the session's folder, follows up in it, and throws it away on close, the session byte for byte as it was", async () => {
    const { runner, calls } = standIns();
    const config = join(root, "claude");
    const project = join(root, "work");
    mkdirSync(join(config, "projects", "-work"), { recursive: true });
    mkdirSync(project);
    const path = join(config, "projects", "-work", `${CLAUDE_SESSION}.jsonl`);
    writeFileSync(path, `${JSON.stringify({ type: "user", cwd: project, sessionId: CLAUDE_SESSION, message: { role: "user", content: "fix the retry test" } })}\n`);
    const before = snapshot(config);
    const original = readFileSync(path);
    const from = sources({ source: "claude-transcript", path }, runner);

    const first = await ask(from);
    expect(first).toMatchObject({ status: 200, body: { answer: CLAUDE_ANSWER, via: "fork" } });
    const [asked] = calls();
    expect(asked?.args.slice(0, 5)).toEqual(["-p", "--resume", CLAUDE_SESSION, "--fork-session", "--session-id"]);
    expect(asked?.stdin).toContain("Side question: is the retry test flaky?");
    // the prompt goes on standard input: a Windows .cmd shim takes no line break in its arguments
    expect(asked?.args.some((arg) => arg.includes("\n") || arg.includes("retry test"))).toBe(false);
    expect(asked?.cwd).toBe(project);
    const copy = asked!.args[5]!;
    expect(existsSync(join(config, "projects", "-work", `${copy}.jsonl`))).toBe(true);
    expect(listed()).toMatchObject([{ kind: "claude", config, id: copy, proof: { path: join(config, "projects", "-work", `${copy}.jsonl`) } }]);

    expect(await follow(from, first.body["thread"])).toEqual({ status: 200, body: { answer: CLAUDE_ANSWER, via: "fork", thread: first.body["thread"] } });
    expect(calls()[1]?.args.slice(0, 3)).toEqual(["-p", "--resume", copy]);
    expect(calls()[1]?.args).not.toContain("--fork-session");
    expect(calls()[1]?.stdin).toContain("and which line?");
    expect(readFileSync(path)).toEqual(original);

    expect(await close(from, first.body["thread"])).toEqual({ status: 200, body: { ok: true } });
    expect(snapshot(config)).toEqual(before);
    expect(listed()).toEqual([]);
    expect((await follow(from, first.body["thread"])).body).toMatchObject({ error: { code: "side_question_gone" } });
  });

  it("runs nothing for a follow-up whose request was stopped before it was read", async () => {
    const { runner, calls } = standIns();
    const config = join(root, "claude");
    mkdirSync(join(config, "projects", "-work"), { recursive: true });
    const path = join(config, "projects", "-work", `${CLAUDE_SESSION}.jsonl`);
    writeFileSync(path, `${JSON.stringify({ type: "user", cwd: root, sessionId: CLAUDE_SESSION, message: { role: "user", content: "fix the retry test" } })}\n`);
    const from = sources({ source: "claude-transcript", path }, runner);
    const first = await ask(from);
    const stopped = new AbortController();
    stopped.abort();

    const request = new Request("http://localhost/api/pane/side-question", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ pane_id: "w1:p1", question: "and which line?", thread: first.body["thread"] }), signal: stopped.signal });
    const response = await handleSideQuestionRequest(request, "/api/pane/side-question", from);

    expect(response?.status).toBeGreaterThanOrEqual(400);
    expect(calls()).toHaveLength(1);
    expect(await follow(from, first.body["thread"])).toMatchObject({ status: 200, body: { answer: CLAUDE_ANSWER } });
    await close(from, first.body["thread"]);
  });

  it("asks Codex in a read-only fork of the thread, follows up with resume, and deletes the fork on close, its sessions as they were", async () => {
    const { runner, calls } = standIns();
    const home = join(root, "codex");
    mkdirSync(join(home, "sessions"), { recursive: true });
    const path = join(home, "sessions", `rollout-2026-12-01T00-38-30-${CODEX_THREAD}.jsonl`);
    writeFileSync(path, `${JSON.stringify({ type: "session_meta", payload: { id: CODEX_THREAD } })}\n`);
    const before = snapshot(home);
    const from = sources({ source: "codex-transcript", path, codexHome: home }, runner);

    const first = await ask(from);
    expect(first).toMatchObject({ status: 200, body: { answer: CODEX_ANSWER, via: "fork" } });
    expect(calls()[0]?.args).toContain(CODEX_THREAD);
    expect(calls()[0]?.args.at(-1)).toBe("-");
    expect(calls()[0]?.stdin).toContain("Side question: is the retry test flaky?");
    expect(listed()).toMatchObject([{ kind: "codex", id: CODEX_COPY, home }]);

    expect(await follow(from, first.body["thread"])).toMatchObject({ status: 200, body: { answer: CODEX_ANSWER } });
    expect(calls()[1]?.args.slice(-3, -1)).toEqual(["resume", CODEX_COPY]);
    expect(snapshot(home)[relative(home, path)]).toBe(before[relative(home, path)]!);

    await close(from, first.body["thread"]);
    expect(calls().at(-1)?.args).toEqual(["delete", "--force", CODEX_COPY]);
    expect(snapshot(home)).toEqual(before);
  });

  it("asks OmO in a fork written to a folder of its own, follows up in that session, and deletes the folder on close", async () => {
    const { runner, calls } = standIns();
    const sessions = join(root, "omo", "sessions", "--work--");
    mkdirSync(sessions, { recursive: true });
    const path = join(sessions, "2026-12-01T00-38-30-357Z_01a22f09-f0d5-7ce5-9c15-ac4e2ce617a1.jsonl");
    writeFileSync(path, `${JSON.stringify({ type: "session", version: 3, id: "01a22f09-f0d5-7ce5-9c15-ac4e2ce617a1", cwd: "/work" })}\n`);
    const before = snapshot(join(root, "omo"));
    const from = sources({ source: "omo-transcript", path }, runner);

    const first = await ask(from);
    expect(first).toMatchObject({ status: 200, body: { answer: OMO_ANSWER, via: "fork" } });
    const [folder] = readdirSync(join(root, "scratch"));
    expect(await follow(from, first.body["thread"])).toMatchObject({ status: 200, body: { answer: OMO_ANSWER } });
    expect(calls()[1]?.args.slice(0, 3)).toEqual(["-p", "--session", join(root, "scratch", folder!, "2026-12-01T00-40-35-755Z_01a22f0b-daab-7bb2-a015-0a3ddaac7e2e.jsonl")]);
    expect(snapshot(join(root, "omo"))).toEqual(before);

    await close(from, first.body["thread"]);
    expect(readdirSync(join(root, "scratch"))).toEqual([]);
  });

  it("takes OmO's last finished message as its answer, never a message that calls a tool", () => {
    const recorded = readFileSync(join(FIXTURES, "omo-5.1.90-fork.jsonl"), "utf8").trim().split("\n");
    const toolCall = recorded.findIndex((line) => line.includes("\"toolCall\""));
    expect(omoAnswer(recorded.join("\n"))).toBe(OMO_ANSWER);
    expect(omoAnswer(recorded.slice(0, toolCall + 1).join("\n"))).toBeNull();
  });

  it("says the agent gave no answer when its CLI prints none, and keeps nothing", async () => {
    const { runner } = standIns();
    const path = join(root, "session_01a22f09-f0d5-7ce5-9c15-ac4e2ce617a1.jsonl");
    writeFileSync(path, "{}\n");
    const silent: CommandRunner = (_executable, args, options) => runner("silent", args, options);

    expect(await ask(sources({ source: "omo-transcript", path }, silent))).toMatchObject({ status: 502, body: { error: { code: "side_question_failed" } } });
    expect(readdirSync(join(root, "scratch"))).toEqual([]);
    expect(listed()).toEqual([]);
  });

  it("throws away, at the next start, a copy a run before could not, and never a session made before that run", async () => {
    const config = join(root, "leftover");
    const copy = "0b9f6a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
    const folder = join(config, "projects", "-work");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${CLAUDE_SESSION}.jsonl`), "{}\n");
    const since = Date.now() - 1000;
    writeFileSync(join(folder, `${copy}.jsonl`), "{}\n");
    const real = { kind: "claude", config, id: CLAUDE_SESSION, proof: { path: join(folder, `${CLAUDE_SESSION}.jsonl`), since: Date.now() + 60_000 } };
    writeFileSync(join(root, "side-questions.json"), JSON.stringify([{ kind: "claude", config, id: copy, proof: { path: join(folder, `${copy}.jsonl`), since } }, real]));

    await startSideQuestions(join(root, "side-questions.json"));

    expect(readdirSync(folder)).toEqual([`${CLAUDE_SESSION}.jsonl`]);
    expect(listed()).toEqual([]);
  });

  it("never throws away the thread a failed Codex fork named when it is the one forked from", async () => {
    const calls: string[][] = [];
    const home = join(root, "codex");
    mkdirSync(join(home, "sessions"), { recursive: true });
    const path = join(home, "sessions", `rollout-2026-12-01T00-38-30-${CODEX_THREAD}.jsonl`);
    writeFileSync(path, "{}\n");
    const runner: CommandRunner = async (_executable, args) => {
      calls.push([...args]);
      return { stdout: `${JSON.stringify({ type: "thread.started", thread_id: CODEX_THREAD })}\n`, stderr: "", exitCode: 1, timedOut: false };
    };

    expect(await ask(sources({ source: "codex-transcript", path, codexHome: home }, runner))).toMatchObject({ status: 502 });
    expect(calls.map((call) => call[0])).toEqual(["exec"]);
    expect(existsSync(path)).toBe(true);
  });

  it("chooses another id for Claude's copy when a session already has the one drawn", () => {
    const config = join(root, "claude");
    mkdirSync(join(config, "projects", "-work"), { recursive: true });
    const path = join(config, "projects", "-work", `${CLAUDE_SESSION}.jsonl`);
    writeFileSync(path, "{}\n");
    const drawn = [CLAUDE_SESSION, "0b9f6a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b"];
    const copy = forkCopy({ source: "claude-transcript", path }, "q", { cwd: root, scratch: () => root, newId: () => drawn.shift()! });

    expect(copy?.args).toContain("0b9f6a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b");
    expect(copy?.args).toEqual(expect.arrayContaining(["--resume", CLAUDE_SESSION, "--session-id"]));
  });
});

describe("POST /api/pane/side-question refusals", () => {
  const never: CommandRunner = async () => { throw new Error("nothing may run"); };

  it("answers that the agent cannot take a side question when it has no copy to ask", async () => {
    expect(await ask(sources({ source: "pi-transcript", path: join(root, "pi.jsonl") }, never))).toMatchObject({ status: 422, body: { error: { code: "side_question_unsupported" } } });
  });

  it("answers that there is nothing to ask about yet when the pane has no saved conversation", async () => {
    expect(await ask(sources(null, never))).toMatchObject({ status: 409, body: { error: { code: "side_question_no_conversation" } } });
  });

  it("answers unsupported when the agent's CLI is not installed", async () => {
    const path = join(root, "codex", `rollout-2026-12-01T00-38-30-${CODEX_THREAD}.jsonl`);
    expect(await ask(sources({ source: "codex-transcript", path }, never, { locate: async () => null }))).toMatchObject({ status: 422, body: { error: { code: "side_question_unsupported" } } });
  });

  it("answers gone for a side conversation this server does not keep", async () => {
    expect(await follow(sources(null, never), "not-a-thread")).toMatchObject({ status: 410, body: { error: { code: "side_question_gone" } } });
  });

  it("refuses a request without a question, with an empty one or one over 4,000 characters", async () => {
    const from = sources(null, never);
    expect((await ask(from, { pane_id: "w1:p1" })).status).toBe(400);
    expect((await ask(from, { pane_id: "w1:p1", question: "  " })).status).toBe(400);
    expect(await ask(from, { pane_id: "w1:p1", question: "x".repeat(4001) })).toMatchObject({ status: 400, body: { error: { code: "question_too_long" } } });
  });
});

describe("POST /api/pane/side-question on agy", () => {
  // agy 1.5.21's own files for one side question: the conversation, the annotation naming its open side card, and that card's transcript
  const PARENT = "9d590862-937d-4354-9115-167bb39c5954";
  const SIDE = "c849be6f-0acf-483c-b025-0f39ffd833ae";
  const FALLBACK = "871fa346-64b2-47de-ba0d-a31705dc0b95";
  const transcriptOf = (agy: string, id: string): string => join(agy, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
  const fixture = (name: string): string => readFileSync(join(FIXTURES, name), "utf8");

  function agyStore(): { agy: string; transcript: NativeTranscript } {
    const agy = join(root, "antigravity-cli");
    const path = transcriptOf(agy, PARENT);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, fixture("agy-1.5.21-transcript_full.jsonl"));
    return { agy, transcript: { source: "agy-transcript", path, agy: { root: agy, session: PARENT, path, pid: 1, started: "" } } };
  }

  /**
   * agy -p as 1.5.21 answers: a new conversation (the recorded answer), one it continues, one it no longer has
   * (`gone`: a side conversation whose card closed), and the clean that removes a conversation.
   */
  function agyCli(agy: string, gone: Set<string> = new Set()): { runner: CommandRunner; calls: string[][] } {
    const calls: string[][] = [];
    const runner: CommandRunner = async (_executable, args) => {
      calls.push([...args]);
      const done = (stdout: string, exitCode = 0) => ({ stdout, stderr: "", exitCode, timedOut: false });
      if (args[0] === "conversations") return done("Deleted 1 conversation(s), reclaimed 512.0 KB.\n");
      const conversation = args.includes("--conversation") ? args[args.indexOf("--conversation") + 1]! : null;
      if (conversation && gone.has(conversation)) return done(JSON.stringify({ conversation_id: conversation, status: "ERROR", num_turns: 0, error: `conversation "${conversation}" not found` }), 1);
      if (conversation) {
        // a continued conversation's response repeats its earlier answers; its transcript ends with this run's
        if (existsSync(transcriptOf(agy, conversation))) appendFileSync(transcriptOf(agy, conversation), `${JSON.stringify({ step_index: 9, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-01T15:56:00Z", content: "The colour is **TEAL**." })}\n`);
        return done(JSON.stringify({ conversation_id: conversation, status: "SUCCESS", response: "OK\nThe codeword was `ZEBRA-42`.\nThe colour is **TEAL**.\n" }));
      }
      mkdirSync(join(transcriptOf(agy, FALLBACK), ".."), { recursive: true });
      writeFileSync(transcriptOf(agy, FALLBACK), fixture("agy-1.5.21-print-transcript_full.jsonl"));
      return done(fixture("agy-1.5.21-print.json"));
    };
    return { runner, calls };
  }

  const opensCard = (agy: string, typed: string[]) => async (_pane: string, text: string): Promise<void> => {
    typed.push(text);
    mkdirSync(join(agy, "annotations"), { recursive: true });
    writeFileSync(join(agy, "annotations", `${PARENT}.pbtxt`), fixture("agy-1.5.21-annotation.pbtxt"));
    mkdirSync(join(transcriptOf(agy, SIDE), ".."), { recursive: true });
    writeFileSync(transcriptOf(agy, SIDE), fixture("agy-1.5.21-side-transcript_full.jsonl"));
  };

  it("types agy's own /btw, reads the answer from the side conversation it opened, and follows up in that side conversation", async () => {
    const { agy, transcript } = agyStore();
    const before = snapshot(join(agy, "brain", PARENT));
    const typed: string[] = [];
    const { runner, calls } = agyCli(agy);
    const from = sources(transcript, runner, { terminal: { prompt: opensCard(agy, typed) }, agyPollMs: 5 });

    const first = await ask(from, { pane_id: "w1:p1", question: "what was\nthe codeword?" });
    expect(first).toMatchObject({ status: 200, body: { answer: "The codeword was `ZEBRA-42`.", via: "agent" } });
    expect(typed).toEqual(["/btw what was the codeword?"]);
    expect(calls).toEqual([]);

    expect(await follow(from, first.body["thread"], "and the colour?")).toMatchObject({ status: 200, body: { answer: "The colour is **TEAL**.", via: "agent" } });
    expect(calls[0]?.slice(-4, -2)).toEqual(["--conversation", SIDE]);
    expect(snapshot(join(agy, "brain", PARENT))).toEqual(before);

    await close(from, first.body["thread"]);
    expect(calls).toHaveLength(1);
    expect(existsSync(transcriptOf(agy, SIDE))).toBe(true);
  });

  it("types a second /btw on the same pane only after agy named the first one's card, so each question gets its own answer", async () => {
    const { agy, transcript } = agyStore();
    const SECOND = "d2e3f4a5-b6c7-4d8e-9f01-a2b3c4d5e6f7";
    const typed: string[] = [];
    let firstTyped!: () => void;
    const typedOnce = new Promise<void>((resolve) => { firstTyped = resolve; });
    const card = (id: string, answer: string): void => {
      mkdirSync(join(transcriptOf(agy, id), ".."), { recursive: true });
      writeFileSync(transcriptOf(agy, id), fixture("agy-1.5.21-side-transcript_full.jsonl").replace("The codeword was `ZEBRA-42`.", answer));
      mkdirSync(join(agy, "annotations"), { recursive: true });
      const ids = [SIDE, SECOND].filter((side) => existsSync(transcriptOf(agy, side)));
      writeFileSync(join(agy, "annotations", `${PARENT}.pbtxt`), ids.map((side) => `side_question_cascade_ids:"${side}"`).join("\n"));
    };
    const prompt = async (_pane: string, text: string): Promise<void> => {
      typed.push(text);
      if (typed.length === 1) firstTyped();
      else card(SECOND, "Second answer.");
    };
    const { runner } = agyCli(agy);
    const from = sources(transcript, runner, { terminal: { prompt }, agyPollMs: 5 });

    const first = ask(from, { pane_id: "w1:p1", question: "first?" });
    const second = ask(from, { pane_id: "w1:p1", question: "second?" });
    await typedOnce;
    expect(typed).toEqual(["/btw first?"]);
    card(SIDE, "First answer.");

    expect((await first).body["answer"]).toBe("First answer.");
    expect((await second).body["answer"]).toBe("Second answer.");
    expect(typed).toEqual(["/btw first?", "/btw second?"]);
  });

  it("asks a follow-up with a summary once agy's side card has closed, keeps that conversation, and removes it on close", async () => {
    const { agy, transcript } = agyStore();
    const { runner, calls } = agyCli(agy, new Set([SIDE]));
    const from = sources(transcript, runner, { terminal: { prompt: opensCard(agy, []) }, agyPollMs: 5 });
    const first = await ask(from, { pane_id: "w1:p1", question: "what was the codeword?" });

    expect(await follow(from, first.body["thread"], "and the colour?")).toMatchObject({ status: 200, body: { answer: "The codeword was **ZEBRA-42**.", via: "summary" } });
    expect(calls[1]?.at(-1)).toContain("Side answer: The codeword was `ZEBRA-42`.");
    expect(calls[1]).not.toContain("--conversation");
    expect(await follow(from, first.body["thread"], "and again?")).toMatchObject({ status: 200, body: { via: "summary" } });
    expect(calls[2]?.slice(-4, -2)).toEqual(["--conversation", FALLBACK]);

    await close(from, first.body["thread"]);
    expect(calls.at(-1)).toEqual(["conversations", "clean", "-y", FALLBACK]);
    expect(existsSync(join(agy, "brain", FALLBACK))).toBe(false);
  });

  it("asks a new agy conversation with a summary when agy waits on a person, continues it, then removes it on close", async () => {
    const { agy, transcript } = agyStore();
    const { runner, calls } = agyCli(agy);
    const prompt = async (): Promise<void> => { throw new Error("nothing is typed into an agy that waits on a person"); };
    const from = sources(transcript, runner, { pane: async () => ({ pane: { ...PANE, agent_status: "blocked" }, cwd: root }), terminal: { prompt } });

    const first = await ask(from, { pane_id: "w1:p1", question: "what was the codeword?" });
    expect(first).toMatchObject({ status: 200, body: { answer: "The codeword was **ZEBRA-42**.", via: "summary" } });
    const asked = calls[0]!;
    expect(asked.slice(0, 3)).toEqual(["--output-format", "json", "--disable-slash-commands"]);
    expect(asked.at(-1)).toContain("Remember this codeword: ZEBRA-42.");
    expect(asked.at(-1)).toContain("Side question: what was the codeword?");
    expect(existsSync(join(agy, "brain", FALLBACK))).toBe(true);

    expect(await follow(from, first.body["thread"], "and the colour?")).toMatchObject({ status: 200, body: { answer: "The colour is **TEAL**.", via: "summary" } });
    expect(calls[1]?.slice(-4, -2)).toEqual(["--conversation", FALLBACK]);

    await close(from, first.body["thread"]);
    expect(calls.at(-1)).toEqual(["conversations", "clean", "-y", FALLBACK]);
    expect(existsSync(join(agy, "brain", FALLBACK))).toBe(false);
    expect(existsSync(transcript.path)).toBe(true);
  });

  it("stops a follow-up still asked when its card closes, then throws the copy away", async () => {
    const { agy, transcript } = agyStore();
    const { runner: base, calls } = agyCli(agy);
    let started!: () => void;
    const asking = new Promise<void>((resolve) => { started = resolve; });
    let stopped = false;
    const runner: CommandRunner = async (executable, args, options) => {
      if (!args.includes("--conversation")) return await base(executable, args, options);
      started();
      await new Promise<void>((resolve) => options.signal?.addEventListener("abort", () => resolve(), { once: true }));
      stopped = true;
      return { stdout: "", stderr: "", exitCode: null, timedOut: false };
    };
    const blocked = { pane: async () => ({ pane: { ...PANE, agent_status: "blocked" as const }, cwd: root }) };
    const from = sources(transcript, runner, { ...blocked, terminal: { prompt: async () => { throw new Error("no typing"); } } });
    const first = await ask(from, { pane_id: "w1:p1", question: "what was the codeword?" });

    const pending = follow(from, first.body["thread"], "and the colour?");
    await asking;
    await close(from, first.body["thread"]);

    expect(stopped).toBe(true);
    expect((await pending).status).toBeGreaterThanOrEqual(400);
    expect(calls.at(-1)).toEqual(["conversations", "clean", "-y", FALLBACK]);
    expect(existsSync(join(agy, "brain", FALLBACK))).toBe(false);
  });

  it("sums up a transcript agy is still writing from its whole records, and keeps a whole last record without its line break", () => {
    const { transcript } = agyStore();
    const whole = agySummary(transcript.path);
    expect(whole).toContain("OK");

    appendFileSync(transcript.path, `{"step_index":2,"source":"USER_EXPLICIT","type":"USER_INP`);
    expect(agySummary(transcript.path)).toBe(whole);

    writeFileSync(transcript.path, fixture("agy-1.5.21-transcript_full.jsonl").trimEnd());
    expect(agySummary(transcript.path)).toBe(whole);
  });

  it("asks with a summary when herdr refuses to type into agy", async () => {
    const { agy, transcript } = agyStore();
    const { runner, calls } = agyCli(agy);
    const terminal = { prompt: async () => { throw new Error("agent_blocked"); } };

    const first = await ask(sources(transcript, runner, { terminal }));
    expect(first).toMatchObject({ status: 200, body: { via: "summary" } });
    expect(calls).toHaveLength(1);
    await close(sources(transcript, runner, { terminal }), first.body["thread"]);
  });
});
