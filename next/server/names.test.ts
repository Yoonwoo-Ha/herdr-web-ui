import { expect, it } from "bun:test";
import { agentNamed } from "../agents/index.ts";
import type { Shape, Tab } from "../protocol/v1.ts";
import { arrange } from "./core.ts";
import { Names } from "./names.ts";
import type { Found } from "./runtime.ts";

const pane = (id: string, agent: string | null, titled: string | null, given: string | null = null): Found => ({ kind: "pane", id, agent: agent ? agentNamed(agent) : null, status: "working", folder: "/home/sam/shop", titled, given, terminal: "1" });
const tab = (name: string | null, ...panes: string[]): Tab => ({ kind: "tab", id: panes[0]!, name, shape: panes.map((pane): Shape => ({ pane })).reduce((first, second): Shape => ({ split: "right", share: 0.5, first, second })), alone: null });
const names = (found: Found[], tabs: Tab[] = []): string[] => new Names().of(found, tabs).map(({ title, topic }) => topic ? `${title} / ${topic}` : title);

it("calls a pane by what somebody called it or its tab, then what its agent calls the conversation, then its folder", () => {
  const found = [pane("a", "claude", "✳ Fix the login"), pane("b", "claude", "✳ Fix the login", "Payments"), pane("c", "codex", "Stock | shop"), pane("d", null, "vim"), pane("e", null, "vim"), pane("f", "claude", "Claude Code"), pane("g", "claude", null)];
  expect(names(found, [tab("Login page", "a"), tab("Money", "b"), tab("Numbers", "c", "d"), tab("Notes", "e"), tab(null, "f")]))
    .toEqual(["Login page / Fix the login", "Payments / Fix the login", "Numbers / Stock", "shop", "Notes", "shop", "shop"]);
});

it("knows of each agent what of its title is the conversation's name", () => {
  const says = (agent: string, ...titles: string[]): string[] => titles.map((title) => names([pane("a", agent, title)])[0]!);
  // an agent that has not named its terminal leaves there what the shell called it
  expect(says("claude", "✳ Fix the login", "/review the login", "sam@desk: ~/shop", "~/shop", "/home/sam/shop", "/srv/old")).toEqual(["Fix the login", "/review the login", "shop", "shop", "shop", "shop"]);
  expect(says("agy", "agy --conversation 1", "cd '/home/sam/web' && agy --conversation ", "agy")).toEqual(["shop", "shop", "shop"]);
  expect(says("agy", "Antigravity CLI · Fix the login", "⚑ 1 needs you · Fix the login", "⚑ 2 need you · Antigravity CLI · Fix the login", "Fix the login", "⚑ 1 needs you", "Antigravity CLI")).toEqual([...Array<string>(4).fill("Fix the login"), "shop", "shop"]);
  expect(says("newcomer", "cd '/home/sam/web' && newcomer resume 12345", "newcomer resume 12345", "/usr/bin/newcomer run --model x", "✳ newcomer guide")).toEqual(["shop", "shop", "shop", "newcomer guide"]);
  expect(says("codex", "⠋ Fix a | b | web", "web", "Fix it", "[ ! ] Action Required | web")).toEqual(["Fix a | b", "shop", "Fix it", "shop"]);
  // a file sent along is no part of it, but one that somebody writes about is
  expect(says("codex", "@/home/sam/My Shop/.ovis/paste-20261104-101500-0a1b2c3d.png Fix it | web", "Look at @/srv/a.txt again | web", "@/srv/a.txt @/srv/b.txt | web", "Fix it /home/sam/shop/.ovis/0a1b2c3d-shot.png | web", "Which? Image 1: /home/sam/shop/.ovis/0a1b2c3d-a.jpg Image 2: /home/sam/shop/.ovis/1a1b2c3d-b.png | web", "Which? Image 1: /srv/kept/a.jpg Image 2: /sr | web", "@/tmp/a.png Look at /tmp/paste-20261104-101500-0a1b2c3d.png | web", "Read `/home/sam/shop/.ovis/.gitignore` | web", "Which? Image 1: @/home/sam/shop/.ovis/0a1b2c3d-a.jpg Image 2: @\"/home/sam/My Shop/.ovis/1a1b2c3d-b.png\" | web", "Which? Image 1: @\"/home/sam/My Shop/.ov | web", "[Image #1] Image 1: @/home/sam/shop/.ovis/0a1b2c3d-a.jpg | web", "Is [Image #1] red? Image 1: @/home/sam/shop/.ovis/0a1b2c3d-a.jpg | web"))
    .toEqual(["Fix it", "Look at again", "shop", "Fix it", "Which?", "Which?", "Look at /tmp/paste-20261104-101500-0a1b2c3d.png", "Read `/home/sam/shop/.ovis/.gitignore`", "Which?", "Which?", "shop", "Is [Image #1] red?"]);
  expect(new Names().of([{ ...pane("a", "codex", "Fix it /home/sam/My Shop/.ovis/0a1b2c3d-shot.png | web"), folder: "/home/sam/My Shop" }], [])[0]!.title).toBe("Fix it");
  expect(says("pi", "π - Fix the login - web", "π - web")).toEqual(["Fix the login", "shop"]);
  expect(says("omo", "OmO - Running shoes - web", "OmO - web", "OmO - Running bash: ls - la", "? Which one")).toEqual(["Running shoes", "shop", "shop", "shop"]);
  expect(says("omp", "π > Fix the login", "π ⠋ Fix the login", "π: Fix the login", "π > shop")).toEqual(["Fix the login", "Fix the login", "Fix the login", "shop"]);
  expect(says("opencode", "OC | Fix the login", "OpenCode")).toEqual(["Fix the login", "shop"]);
  expect(says("grok", "Fix the login - grok", "⠋ - Waiting for response… - Fix the login - grok", "⠋ - Responding - grok", "grok")).toEqual(["Fix the login", "Fix the login", "shop", "shop"]);
  expect(says("hermes", "⏳ Fix the login · opus-5.6 · ~/shop", "✓ opus-5.6 · ~/shop", "Hermes")).toEqual(["Fix the login", "shop", "shop"]);
  expect(says("newcomer", "Fix the login", "newcomer")).toEqual(["Fix the login", "shop"]);
});

it("keeps the conversation's name while the title tells only what its agent does, and not for the next one", () => {
  const all = new Names(), after = (agent: string, titled: string): string => all.of([pane("a", agent, titled)], [])[0]!.title;
  expect(["OmO - Fix the login - shop", "OmO - Running bash: bun test", "OmO - PreToolUse: matching project rules", "? Which one", "OmO - shop", "OmO - Running bash: ls"].map((titled) => after("omo", titled)))
    .toEqual(["Fix the login", "Fix the login", "Fix the login", "Fix the login", "shop", "shop"]);
  expect(["Antigravity CLI · Fix the login", "⚑ 1 needs you", "Antigravity CLI"].map((titled) => after("agy", titled))).toEqual(["Fix the login", "Fix the login", "shop"]);
  after("omo", "OmO - Fix the login - shop");
  expect(after("codex", "[ ! ] Action Required")).toBe("shop");
  // herdr gives the ids of its panes again when it starts anew
  after("omo", "OmO - Fix the login - shop");
  expect(all.of([{ ...pane("a", "omo", "OmO - Running bash: ls"), terminal: "2" }], [])[0]!.title).toBe("shop");
  // in herdr-core a terminal stays the same when its agent is started anew
  const core = (pid: number, title: string): string => all.of(arrange([{ address: "t1", state: "live", cwd: "/shop", title, labels: {}, records: {}, status: { app: "omo", state: "working" }, foreground: { pid } }], null, []).panes, [])[0]!.title;
  // what Antigravity reports there comes before its terminal's title; a name that somebody started it with, before both
  const agy = arrange([["t1", "⚑ 1 needs you · Old", "Fix the login"], ["t2", "Antigravity CLI · Fix it", "  "], ["t3", "sam@desk: ~/shop", "Fix the login", "reviewer"], ["t4", "sam@desk: ~/shop", "Antigravity CLI · Fix"]].map(([address, title, topic, name]) => ({ address: address!, state: "live", cwd: "/shop", title, name, labels: {}, records: {}, status: { app: "antigravity", state: "idle", title: topic } })), null, []);
  expect(new Names().of(agy.panes, agy.tabs).map(({ title }) => title)).toEqual(["Fix the login", "Fix it", "reviewer", "Antigravity CLI · Fix"]);
  expect([core(1, "OmO - Fix the login - shop"), core(1, "OmO - Running bash: ls"), core(2, "OmO - Running bash: ls")]).toEqual(["Fix the login", "Fix the login", "shop"]);
});

it("tells which agents nobody has named, nor they themselves", () => {
  const all = new Names();
  all.of([pane("a", "codex", "Fix the login | web"), pane("b", "codex", "web"), { ...pane("c", "codex", "web"), given: "Mine" }], []);
  expect([...all.bare]).toEqual([["b", pane("b", "codex", "web").terminal]]);
});
