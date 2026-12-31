import { afterAll, afterEach, expect, it, spyOn } from "bun:test";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { records } from "../agents/claude/records.ts";
import type { Workspace } from "../wire/v1.ts";
import { intoOf, Pulls } from "./pulls.ts";

const root = mkdtempSync(join(tmpdir(), "pulls-")), real = Date.now;
const now = spyOn(Date, "now");
afterEach(() => { now.mockImplementation(real); });
afterAll(() => { now.mockRestore(); rmSync(root, { recursive: true }); });

const workspace = (id: string, repo: string, branch?: string): Workspace => ({ kind: "workspace", id, name: id, panes: [], tabs: [], folder: root, repo: { id: repo, linked: false }, branch });
const pull = (number: number, more: object = {}, checks: string | null = "SUCCESS") =>
  ({ number, title: `T${number}`, url: `https://github.com/a/b/pull/${number}`, state: "OPEN", isDraft: false, isCrossRepository: false, reviewDecision: null, commits: { nodes: [{ commit: { statusCheckRollup: checks && { state: checks } } }] }, ...more });

/** A `gh` that writes down what it was asked, and answers `branches` or `spoken`. */
function scripted(name: string, branches: object, spoken: object): { gh: string; asked: () => string[] } {
  const gh = join(root, name), log = join(root, `${name}.log`);
  writeFileSync(log, "");
  writeFileSync(gh, `#!/bin/sh\necho "$@" >> '${log}'\ncase "$*" in *headRefName*) cat <<'END'\n${JSON.stringify({ data: { repository: branches } })}\nEND\n;; *) cat <<'END'\n${JSON.stringify({ data: spoken })}\nEND\nexit 1;; esac\n`);
  chmodSync(gh, 0o755);
  return { gh, asked: () => readFileSync(log, "utf8").trim().split("\n") };
}
/** What `is` asks for is asked for each time: `gh` has written down a question before the look that asked it is over, and until then no other begins. */
const until = async (is: () => boolean): Promise<void> => { while (!is()) await Bun.sleep(20); };
const told = (pulls: Pulls, all: readonly Workspace[], marks = new Map<string, string>()): unknown[] => pulls.place(all, marks).map((one) => one.pulls?.map(({ number, state }) => `${number} ${state}`).join(", "));

it.skipIf(process.platform === "win32")("asks once for all branches of a repository, once a minute, and tells how each stands", async () => {
  const { gh, asked } = scripted("gh", { b0: { nodes: [pull(1, { state: "MERGED" }), pull(2, { baseRefName: "feat/below" }, "FAILURE"), pull(3, { isCrossRepository: true, baseRefName: "theirs" })] }, b1: { nodes: [pull(4, { isDraft: true })] }, b2: { nodes: [] } }, {});
  const pulls = new Pulls({ find: async () => ({ chat: null }) }, [gh]), all = [workspace("a", "r", "feat/a"), workspace("b", "r", 'od"d'), workspace("c", "r", "main"), workspace("d", "r"), { ...workspace("e", "r"), repo: undefined }];
  // it asks for the list again and again, and `gh` only once
  await until(() => told(pulls, all)[0] !== undefined);
  expect(told(pulls, all)).toEqual(["2 failing, 1 merged", "4 draft", undefined, undefined, undefined]);
  // what is merged is compared with nothing any more
  expect(pulls.place(all, new Map()).map(({ base }) => base)).toEqual(["feat/below", undefined, undefined, undefined, undefined]);
  expect(asked()).toHaveLength(1);
  expect(asked()[0]).toContain('b1:pullRequests(headRefName:"od\\"d",last:5)');
  now.mockImplementation(() => real() + 61_000);
  await until(() => { told(pulls, all); return asked().length > 1; });
  told(pulls, all);
  expect(asked()).toHaveLength(2);
});

it.skipIf(process.platform === "win32")("tells those that were spoken of in a workspace or opened there by a command, also while its agent is still at work", async () => {
  const { gh, asked } = scripted("spoken", {}, { p0: { pullRequest: pull(7, {}, "PENDING") }, p1: { pullRequest: null }, p2: null });
  let other: { records?: typeof records } | null = null;
  const record = join(root, "talk.jsonl"), at = (minute: number): string => new Date(Date.UTC(2026, 0, 1, 9, minute)).toISOString();
  const says = (minute: number, content: object[], type = "assistant"): void => appendFileSync(record, `${JSON.stringify({ type, uuid: `u${minute}`, timestamp: at(minute), message: { role: type, content } })}\n`);
  const runs = (minute: number, command: string, answer: string): void => {
    says(minute, [{ type: "tool_use", id: `c${minute}`, name: "Bash", input: { command, description: "Publish changes" } }]);
    says(minute, [{ type: "tool_result", tool_use_id: `c${minute}`, content: answer }], "user");
  };
  says(1, [{ type: "text", text: "https://github.com/no/where/pull/1, https://github.com/a/b/pull/9x" }]);
  runs(2, "cat notes.md", "gh pr create\nhttps://github.com/c/d/pull/4");
  runs(2, "rg -n 'gh pr create' docs", "docs/a.md: gh pr create prints https://github.com/c/d/pull/4");
  runs(2, "rg 'other|gh pr create' docs", "https://github.com/c/d/pull/4");
  runs(3, "git push && gh pr create --fill", "https://github.com/A/b/pull/8");
  says(4, [{ type: "text", text: "It follows https://github.com/a/b/pull/7/files." }]);
  const pulls = new Pulls({ find: async () => other ? { agent: other, chat: null } : { agent: { records }, chat: { records, record } } }, [gh]), all = [{ ...workspace("a", "r"), panes: ["p"] }], marks = new Map([["p", "working"]]);
  await until(() => told(pulls, all, marks)[0] !== undefined);
  expect(told(pulls, all, marks)).toEqual(["7 pending"]);
  const numbers = (question: string): string[] => [...question.matchAll(/owner:"(\w+)",name:"\w+"\)\{pullRequest\(number:(\d+)/g)].map(([, owner, number]) => `${owner} ${number}`);
  expect(numbers(asked()[0]!)).toEqual(["a 7", "a 8", "no 1"]);
  runs(5, "gh pr create", "https://github.com/c/d/pull/5");
  now.mockImplementation(() => real() + 61_000);
  await until(() => { told(pulls, all, marks); return asked().length > 1; });
  expect(numbers(asked()[1]!)).toEqual(["c 5", "a 7", "a 8", "no 1"]);
  // a person's own command, which has not answered yet when it is read
  const typed = (minute: number, content: string): void => appendFileSync(record, `${JSON.stringify({ type: "user", uuid: `t${minute}`, timestamp: at(minute), message: { role: "user", content } })}\n`);
  typed(6, "<bash-input>gh pr create --fill</bash-input>");
  now.mockImplementation(() => real() + 122_000);
  await until(() => { told(pulls, all, marks); return asked().length > 2; });
  typed(7, "<bash-stdout>https://github.com/c/d/pull/6</bash-stdout><bash-stderr></bash-stderr>");
  now.mockImplementation(() => real() + 183_000);
  await until(() => { told(pulls, all, marks); return asked().length > 3; });
  expect(numbers(asked()[3]!)[0]).toBe("c 6");
  // its record is not found for now, and then another agent is there
  for (const [at, agent, left] of [[244_000, { records }, 5], [305_000, {}, 0]] as const) {
    other = agent;
    now.mockImplementation(() => real() + at);
    await until(() => { const [now] = told(pulls, all, new Map([["p", `${at}`]])); return left ? asked().length === left : now === undefined; });
  }
});

it.skipIf(process.platform === "win32")("tells none that was spoken of in a workspace before, whose number a runtime that was started anew gave to another", async () => {
  const { gh, asked } = scripted("anew", {}, { p0: { pullRequest: pull(7) } }), record = join(root, "anew.jsonl");
  writeFileSync(record, `${JSON.stringify({ type: "assistant", uuid: "u1", timestamp: "2026-01-01T09:00:00Z", message: { role: "assistant", content: [{ type: "text", text: "https://github.com/a/b/pull/7" }] } })}\n`);
  const pulls = new Pulls({ find: async () => ({ agent: { records }, chat: { records, record } }) }, [gh]), all = [{ ...workspace("w1", "r"), panes: ["w1:p1"] }];
  const of = (term: string): unknown => pulls.place(all, new Map([["w1:p1", term]]), [{ id: "w1:p1", term }])[0]!.pulls?.map(({ number }) => number);
  await until(() => of("before") !== undefined);
  expect([of("before"), of("anew"), asked().length]).toEqual([[7], undefined, 1]);
});

it("compares a branch with where its pull request goes, only in the repository that this is of", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "into-")));
  try {
    for (const name of ["shop", "other"]) { mkdirSync(join(root, name, ".git"), { recursive: true }); writeFileSync(join(root, name, ".git", "HEAD"), "ref: refs/heads/dev\n"); }
    const on = (id: string, repo: string, base?: string) => ({ kind: "workspace", id, name: id, panes: [], branch: "dev", repo: { id: join(root, repo, ".git"), linked: false }, ...base && { base } }) as unknown as Workspace;
    const all = [on("a", "shop", "release"), on("b", "other")];
    expect([await intoOf(all, "dev", join(root, "shop")), await intoOf(all, "dev", join(root, "other")), await intoOf(all, "main", join(root, "shop"))]).toEqual(["release", undefined, undefined]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
