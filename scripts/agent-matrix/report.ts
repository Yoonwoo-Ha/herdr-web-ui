/**
 * The agent x scenario matrix from the runs scripts/agent-matrix/dispatch.ts copied back:
 *
 *   bun scripts/agent-matrix/report.ts <out> > matrix.md
 *
 * Each agent's row is its latest run of the whole scenario list; runs of a few scenarios (--only) are listed after the
 * matrix as repeats, so a failure seen twice can be told from one seen once.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SCENARIOS } from "./scenarios.ts";

interface Run {
  dir: string;
  agent: string;
  version: string | null;
  revision: string;
  host: string;
  startedAt: string;
  seconds: number;
  setupError: string | null;
  /** why this host's kernel names no unix socket peer, or null (absent in runs made before the check) */
  peerLookup?: string | null;
  results: { id: string; verdict: string; note: string; evidence: string[] }[];
}

const out = process.argv[2];
if (!out) throw new Error("usage: bun scripts/agent-matrix/report.ts <out>");
const runs: Run[] = readdirSync(out)
  .filter((name) => existsSync(join(out, name, "results.json")))
  .map((name) => ({ dir: name, ...JSON.parse(readFileSync(join(out, name, "results.json"), "utf8")) }));
const full = (run: Run) => run.results.length >= SCENARIOS.length;
// Ovis says itself that it reads no chat of this agent ("Ovis can't read X conversations yet"): a chat scenario's
// failure there is that stated limit, shown as N/A with the reason, the original verdict kept in the note
const UNREAD_CHAT = /Ovis can't read [A-Za-z ]+ conversations yet/;
for (const run of runs) {
  const told = run.results.find((result) => UNREAD_CHAT.test(result.note))?.note.match(UNREAD_CHAT)?.[0];
  if (!told) continue;
  for (const result of run.results) {
    if (result.verdict !== "FAIL" || !["chat-first", "status-working-ready", "multi-turn", "markdown", "long-output", "korean-chat", "approval-deny", "approval-approve", "approval-always", "question-card", "interrupt", "queued-input"].includes(result.id)) continue;
    result.verdict = "N/A";
    result.note = `Ovis: "${told}" (chat unsupported by design; was FAIL: ${result.note.slice(0, 160)})`;
  }
}
const latest = new Map<string, Run>();
for (const run of runs.filter(full).sort((a, b) => a.startedAt.localeCompare(b.startedAt))) latest.set(run.agent, run);

const mark: Record<string, string> = { PASS: "PASS", FAIL: "**FAIL**", "N/A": "N/A", SKIP: "skip" };
const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\n/g, " ");
const lines: string[] = [];
lines.push(`| agent | version | ${SCENARIOS.map((scenario) => scenario.id).join(" | ")} |`);
lines.push(`|---|---|${SCENARIOS.map(() => "---").join("|")}|`);
for (const run of [...latest.values()].sort((a, b) => a.agent.localeCompare(b.agent))) {
  const verdicts = SCENARIOS.map((scenario) => mark[run.results.find((result) => result.id === scenario.id)?.verdict ?? ""] ?? "-");
  lines.push(`| ${run.agent} | ${cell(run.version ?? "?")} | ${verdicts.join(" | ")} |`);
}
lines.push("", "## Runs in the matrix", "");
for (const run of [...latest.values()].sort((a, b) => a.agent.localeCompare(b.agent))) {
  const count = (verdict: string) => run.results.filter((result) => result.verdict === verdict).length;
  lines.push(`- ${run.agent}: \`${run.dir}\`, revision ${run.revision.slice(0, 10)}, ${run.host}, ${Math.round(run.seconds / 60)} min, ${count("PASS")} pass / ${count("FAIL")} fail / ${count("N/A")} N/A / ${count("SKIP")} skip${run.peerLookup ? `, ${run.peerLookup}` : ""}${run.setupError ? `, setup error: ${cell(run.setupError.split("\n")[0]!.slice(0, 200))}` : ""}`);
}
lines.push("", "## Failures and N/A, with notes", "");
for (const run of [...latest.values()].sort((a, b) => a.agent.localeCompare(b.agent))) {
  for (const result of run.results.filter((item) => item.verdict === "FAIL" || item.verdict === "N/A")) {
    lines.push(`- ${run.agent} / ${result.id} (${result.verdict}): ${cell(result.note.slice(0, 400))}${result.evidence.length ? ` [${result.evidence.map((file) => `${run.dir}/${file}`).join(", ")}]` : ""}`);
  }
}
const repeats = runs.filter((run) => !full(run)).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
if (repeats.length) {
  lines.push("", "## Repeat runs (a few scenarios)", "");
  for (const run of repeats) {
    lines.push(`- ${run.agent} \`${run.dir}\`: ${run.results.map((result) => `${result.id} ${result.verdict}`).join(", ")}`);
    for (const result of run.results.filter((item) => item.verdict === "FAIL")) lines.push(`  - ${result.id}: ${cell(result.note.slice(0, 300))}`);
  }
}
console.log(lines.join("\n"));
