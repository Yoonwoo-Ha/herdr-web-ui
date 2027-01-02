import { keyOf, type Entry, type Pane } from "../../../packages/wire/v1.ts";
import { ScriptedPc } from "../ways/server.ts";
import type { ScriptedTerminal } from "../ways/terminal.ts";
import { words as w } from "./words.ts";
export { words } from "./words.ts";

const folder = "/home/demo/market", branch = "fix/double-tap";
const code = `export async function order(button: HTMLButtonElement) {
  button.disabled = true;
  try {
    await submitOrder();
  } finally {
    button.disabled = false;
  }
}
`;
const patch = `diff --git a/order.ts b/order.ts
--- a/order.ts
+++ b/order.ts
@@ -1,3 +1,8 @@
 export async function order(button: HTMLButtonElement) {
-  await submitOrder();
+  button.disabled = true;
+  try {
+    await submitOrder();
+  } finally {
+    button.disabled = false;
+  }
 }
`;

/** Only this short command list has answers. No input is evaluated or passed to a process. */
export function shell(terminal: ScriptedTerminal): ScriptedTerminal {
  if (terminal.onType) return terminal;
  const prompt = "\x1b[36mmarket\x1b[0m $ ";
  terminal.print(`${w.demo} · ${w.hint}\r\n\r\n${prompt}`);
  const escape = "\x1b", control = new RegExp(escape + "\\[[0-9;?]*[a-zA-Z~]", "g");
  let line = "";
  terminal.onType = (input) => {
    for (const key of input.replace(control, "")) {
      if (key === "\r" || key === "\n") {
        const command = line.trim();
        const answer = command === "ls" ? "README.md  order.ts" : command === "pwd" ? folder
          : command === "cat order.ts" ? code.trimEnd() : command === "bun test" ? "12 pass\n0 fail"
          : command.startsWith("echo ") ? command.slice(5) : command === "help" ? w.hint : command ? w.unknown + " " + w.hint : "";
        terminal.print("\r\n" + (answer ? answer.replaceAll("\n", "\r\n") + "\r\n" : "") + prompt);
        line = "";
      } else if (key === "\x7f" || key === "\b") {
        if (line) { terminal.print("\b \b"); line = line.replace(/.$/u, ""); }
      } else if (key === "\x03") { terminal.print("^C\r\n" + prompt); line = ""; }
      else if (key >= " " && line.length < 1024) { line += key; terminal.print(key); }
    }
  };
  return terminal;
}

const codex = { id: "codex", name: "Codex" }, claude = { id: "claude", name: "Claude Code" }, pi = { id: "pi", name: "Pi" }, agy = { id: "agy", name: "Antigravity" };
const now = Date.now();
function computer(name: string, panes: [string, Pane["agent"], Pane["status"], number, string, string][]): ScriptedPc {
  const pc = new ScriptedPc();
  pc.put(
    { kind: "pc", name, runtime: "herdr-core", version: "0.9.3", run: "demo", usage: true, settings: { showUsage: true }, problem: null, workspaces: ["market"], pins: [],
      ...name === "Studio" && { others: [{ id: "mini", name: "Mini", way: "address" }] } },
    { kind: "workspace", id: "market", name: "market", branch, folder, repo: { id: folder + "/.git", linked: false },
      panes: panes.map(([id]) => id), tabs: panes.map(([id]) => id + "-tab") },
  );
  pc.load = { ...pc.load, cores: 8, memory: { used: 6 * 2 ** 30, size: 16 * 2 ** 30 }, disks: [{ path: "/", used: 84 * 2 ** 30, size: 256 * 2 ** 30 }] };
  pc.agents = [codex, claude, agy, pi];
  // as their programs listed them in January 2027
  const levels = ["low", "medium", "high", "xhigh", "max"].map((id) => ({ id, label: id })), offers: readonly (readonly [agent: string, ...models: (readonly [id: string, label: string])[]])[] = [
    ["claude", ["opus", "Opus 5.6"], ["claude-fable-5-2[1m]", "Fable 5.2"], ["sonnet", "Sonnet 5.6"], ["haiku", "Haiku 5.5"]],
    ["codex", ["gpt-6.3-astra", "GPT-6.3-Astra"], ["gpt-6.2-sol", "GPT-6.2-Sol"], ["gpt-6.1-terra", "GPT-6.1 Terra"], ["gpt-6-luna", "GPT-6-Luna"]],
    ["agy", ["gemini-4-neon-high", "Gemini Neon (High)"], ["gemini-4-neon-medium", "Gemini Neon (Medium)"], ["gemini-4-carbon-medium", "Gemini Carbon (Medium)"]],
    ["pi", ["openai/gpt-6.3-astra", "GPT-6.3-Astra"], ["anthropic/claude-opus-5-6", "Opus 5.6"]],
  ];
  for (const [agent, ...models] of offers) pc.agentModels.set(agent, { models: models.map(([id, label]) => ({ id, label, ...agent !== "pi" && { efforts: levels } })), efforts: [] });
  // two plans, so that there is something to look at where the limits are
  const plans = [["claude", "Max", .38, .71], ["codex", "Pro", .12, .45]] as const;
  pc.preferences["showUsage"] = true;
  pc.usage = { providers: plans.map(([id, plan]) => ({ id, key: `${id}:demo`, account: "you@example.com", plan, problem: null })), removed: [] };
  if (name === "Studio") for (const [place, [agent, plan, session, week]] of plans.entries()) pc.put({ kind: "limit", id: `${agent}|you@example.com|`, agent, account: "you@example.com", plan, place, read: Date.now(), extra: null, problem: null,
    windows: [{ span: "session", of: null, used: session, resets: Date.now() + 2 * 3_600_000 }, { span: "week", of: null, used: week, resets: Date.now() + 60 * 3_600_000 }] });
  pc.telemetryEnabled = false;
  pc.countsBlocked = true;
  pc.files.set(folder + "/order.ts", code);
  pc.files.set(folder + "/README.md", "# Market\n\n" + w.ready + "\n");
  pc.changes = { root: folder, branch, main: null, from: "abc1234", cut: false, files: [
    { path: "order.ts", was: null, what: "changed", added: 6, removed: 1, now: "v2" },
  ] };
  pc.patches.set("order.ts", patch);
  for (const [id, agent, status, index, request, response] of panes) {
    pc.put({ kind: "tab", id: id + "-tab", name: null, shape: { pane: id }, alone: null },
      { kind: "pane", id, agent, status, title: w.titles[index]!, folder, since: now - (index + 1) * 60_000, said: response });
    const entries: Entry[] = [{ type: "user", text: request, id: "ask", at: now - 300_000, files: [] }];
    if (id === "order") entries.push(
      { type: "tool", name: "Edit", summary: "order.ts", id: "edit", at: now - 240_000, ok: true, detail: false },
      { type: "tool", name: "Bash", summary: "bun test", id: "test", at: now - 180_000, ok: true, detail: false },
    );
    entries.push({ type: "text", text: response, id: "reply", at: now - 120_000 });
    if (id === "order") entries.push({ type: "files", id: "files", at: now - 90_000, changed: ["order.ts"], lines: [{ added: 6, removed: 1 }] });
    pc.chats.set(id, entries);
  }
  let serial = 0;
  // An answer and a follow-up can arrive together. Only the last reply ends that stretch of work.
  const pending = new Map<string, { count: number; since: number }>();
  const reply = (pane: string, text: string): void => {
    const key = "pane:" + pane, current = pc.entities.get(key);
    const active = current?.kind === "pane" && current.status === "working" ? pending.get(pane) : undefined;
    const work = active ?? { count: 0, since: Date.now() };
    pending.set(pane, work);
    work.count++;
    pc.change(pane, { status: "working", since: work.since });
    setTimeout(() => {
      if (pending.get(pane) !== work) return;
      const current = pc.entities.get(key);
      if (current?.kind !== "pane" || current.status !== "working") { pending.delete(pane); return; }
      pc.say(pane, { type: "text", text, id: String(++serial), at: Date.now() });
      if (--work.count === 0) {
        pending.delete(pane);
        pc.change(pane, { status: "done", said: text, since: Date.now() });
      }
    }, 650);
  };
  pc.onMessage = (pane, { text, files }) => {
    pc.say(pane, { type: "user", text, files, id: String(++serial), at: Date.now() });
    reply(pane, w.reply);
  };
  pc.onAnswer = (question, answer) => {
    pc.gone(keyOf(question));
    reply(question.pane, answer.options.includes("1") ? w.pushed : w.stayed);
  };
  return pc;
}

export function makePcs(): Map<string, ScriptedPc> {
  const studio = computer("Studio", [
    ["order", codex, "blocked", 0, w.ask, w.ready],
    ["receipt", claude, "done", 1, w.receipt, w.receiptDone],
    ["slow", pi, "working", 2, w.test, w.testing],
  ]);
  studio.put({ kind: "question", id: "push", pane: "order", asked: now - 30_000, text: w.question, about: "git push origin " + branch,
    options: [{ id: "1", label: w.yes, detail: null }, { id: "2", label: w.no, detail: null }], many: false, write: false });
  return new Map([["", studio], ["mini", computer("Mini", [["history", claude, "idle", 3, w.history, w.grouped]])]]);
}
