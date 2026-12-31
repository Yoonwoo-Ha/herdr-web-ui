import { afterAll, expect, it, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import type { Receipt } from "../wire/v1.ts";
import { createNext } from "./index.ts";
import type { Runtime } from "./runtime.ts";
import { Turns } from "./turns.ts";
import { change } from "./work.ts";

const root = mkdtempSync(join(tmpdir(), "ovis-begun-")), claude = agentOf("claude")!, was = { ...claude };
// one that is on every PC
const PROGRAM = process.platform === "win32" ? "whoami" : "expr";
Object.assign(claude, { start: () => [PROGRAM] });
afterAll(() => { Object.assign(claude, was); rmSync(root, { recursive: true }); });

/** Starts an agent with `text` where the shell calls itself so, and sends the same message as the page does. `shows`: what stands there after so many times of typing, of an agent from the first on. */
async function begin(shell: string, text: string, shows: (typed: number) => string = () => "$") {
  const typed: string[] = [], folder = mkdtempSync(join(root, "pc-")), none = (): never => { throw new Error("Nothing else is asked for"); };
  const runtime = {
    kind: "herdr", history: none, open: none, watched: none, seen: none, state: async () => ({ agent: typed.length ? "claude" : null, status: typed.length > 2 ? "working" : "idle", mark: `${typed.length}`, since: null }),
    read: async () => ({ version: "1", workspaces: [], tabs: [], marks: new Map(), panes: [{ kind: "pane", id: "p", agent: null, status: "idle", given: null, titled: null, terminal: "1", folder: root }] }),
    screen: async () => shows(typed.length), change: async () => "p", running: async () => ({ folder: root, processes: [{ pid: 2 ** 30, argv: [typed.length ? "claude" : shell] }], session: null }),
    type: async (_: string, input: Parameters<Runtime["type"]>[1]) => { typed.push("command" in input ? input.command! : JSON.stringify(input)); },
  } as unknown as Runtime;
  const next = createNext(runtime, folder), request = crypto.randomUUID();
  const post = async (path: string, body: object) => await (await next.fetch(new Request(`http://pc/v1/${path}`, { method: "POST", body: JSON.stringify(body) })))!.json();
  const made = await post("layout", { do: "new_workspace", folder: root, start: { agent: "claude", first: { request, text } } });
  const receipt = await post("panes/p/message", { request, conversation: null, text, files: [] }) as Receipt, file = join(folder, "next-first", request);
  return { made, receipt, typed, words: existsSync(file) ? readFileSync(file, "utf8") : null };
}

it("starts an agent with its first message in every shell that is known to hand it on, and types it nowhere", async () => {
  // a login shell has a hyphen before its name, as each one on a Mac
  for (const shell of ["-zsh", "-bash", "/bin/sh", "-fish"]) {
    const { made, receipt, typed, words } = await begin(shell, "Fix the login\nand its tests");
    expect([shell, made, receipt.result, typed.length, words]).toEqual([shell, { pane: "p" }, "delivered", 1, "Fix the login\nand its tests"]);
    expect(typed[0]).toMatch(shell === "-fish" ? /(?:expr|whoami\.exe'?) \(command cat '[^']+' \| string collect\)$/ : /(?:expr|whoami\.exe'?) "\$\(command cat '[^']+'\)"$/);
  }
}, 30_000);

it("types the first message into the line of its agent once that is there, where the command could not take it, and into no question", async () => {
  const [line, trust] = await Promise.all(["2.1.354-input-draft.ansi", "2.1.356-trust.txt"].map((name) => Bun.file(join(import.meta.dir, "../agents/claude/recordings", name)).text())) as [string, string];
  const text = "Fix 로그인\nand 100% of its tests", sent = await begin("nu", text, (typed) => typed === 0 ? "$" : line.replace("leftover 글", typed === 2 ? text.replace("\n", "\n  ") : ""));
  expect([sent.receipt.result, sent.words, sent.typed.slice(1)]).toEqual(["delivered", null, [JSON.stringify({ text }), JSON.stringify({ key: "enter" })]]);
  expect(sent.typed[0]).not.toContain("Fix");
  const asked = await begin("cmd.exe", text, (typed) => typed === 0 ? "$" : trust);
  expect([asked.receipt, asked.words, asked.typed.length]).toEqual([expect.objectContaining({ result: "refused", why: "question" }), null, 1]);
}, 30_000);

it("lets no agent take the words for an option, a file or a command of its own", async () => {
  const words = await Promise.all(["--help", "@src/a.ts explain", "logout", "update\n", "/init", "Log out", "계속"].map(async (text) => (await begin("bash", text)).words));
  expect(words).toEqual([" --help", " @src/a.ts explain", " logout", " update", "/init", "Log out", " 계속"]);
}, 30_000);

it("takes away what an Ovis left there that ended before it could", () => {
  const folder = mkdtempSync(join(root, "old-")), place = join(folder, "next-first");
  mkdirSync(place);
  for (const name of ["old", "new"]) writeFileSync(join(place, name), "words");
  utimesSync(join(place, "old"), 1, 1);
  createNext({ kind: "herdr" } as Runtime, folder);
  expect(readdirSync(place)).toEqual(["new"]);
});

it("puts the words the host has for the folder before those that were chosen, and starts the agent without them where they fail", async () => {
  const typed: string[] = [], warn = spyOn(console, "warn").mockImplementation(() => {});
  const runtime = {
    kind: "herdr", change: async () => "p", screen: async () => "$", type: async (_: string, { command }: { command: string }) => { typed.push(command); },
    // the folder of a new worktree is known only once that is there
    read: async () => ({ version: "1", tabs: [], marks: new Map(), panes: [], workspaces: [{ id: "w2", folder: root, panes: ["p"] }] }),
    running: async () => ({ folder: root, processes: [{ pid: 2 ** 30, argv: ["/bin/sh"] }], session: null }),
  } as unknown as Runtime;
  const start = (adds: Parameters<typeof change>[6]) => change(runtime, { do: "new_worktree", workspace: "w", branch: "retry", start: { agent: "claude", permission: "plan" } }, new Turns(), new AbortController().signal, undefined, undefined, adds);
  try {
    await start((agent, folder) => ["--settings", `${folder}/a line.json`, agent]);
    await start(() => { throw new Error("The disk is full"); });
    expect(typed.map((command) => command.slice(command.indexOf(" --")))).toEqual([` --settings '${root}/a line.json' claude --permission-mode plan`, " --permission-mode plan"]);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally { warn.mockRestore(); }
}, 30_000);
