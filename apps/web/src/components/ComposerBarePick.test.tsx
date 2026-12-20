import { afterEach, beforeEach, expect, it, mock } from "bun:test";
import { act } from "react";
import type { Page } from "../lib/page.fixture.ts";
import { openComposerPage } from "./Composer.fixture.ts";
import { Composer, type ComposerProps } from "./Composer.tsx";
import { composerDrafts } from "../lib/composerDraft.ts";
import type { SlashCommand } from "../../../../packages/protocol/protocol.ts";

const pane = "bare-pick-pane", draftKey = `ovis:composer-draft:${pane}`;
const COMMANDS: SlashCommand[] = [
  { name: "new", description: "a built-in without an argument", source: "builtin" },
  { name: "rename", description: "a built-in with an argument", source: "builtin" },
  { name: "hello", description: "a project command", source: "project" },
  // a server command OpenCode's catalog marks builtin, which its own menu only types
  { name: "review", description: "a server command", source: "builtin" },
  { name: "skill:shared", description: "a namespaced skill", source: "user" },
];
let page: Page;

beforeEach(() => {
  page = openComposerPage({ commands: COMMANDS, globals: ["Event", "CustomEvent"] });
  composerDrafts.set(draftKey, "", "replace");
});

afterEach(async () => {
  await page.close();
  composerDrafts.set(draftKey, "", "replace");
  mock.restore();
});

const box = () => page.one<HTMLTextAreaElement>("textarea.composer-text");
async function type(value: string): Promise<void> {
  await page.type(box(), value);
}
async function enter(): Promise<void> {
  await act(async () => {
    const field = box();
    const event = new page.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, keyCode: 13 });
    Reflect.apply(field.dispatchEvent, field, [event]);
  });
}

async function pickAndSend(agent: string, typed: string, then?: string): Promise<unknown[]> {
  const sent: unknown[][] = [];
  const props: ComposerProps = { paneId: pane, agent, agentStatus: "idle", connected: true, autoFocus: false, onSend: (...args) => { sent.push(args); return true; }, onAbort() {}, onUploadImage: async () => "" };
  await page.render(<Composer {...props} />);
  await type(typed);
  await enter();
  if (then !== undefined) await type(then);
  await enter();
  return sent.map((call) => call[0]);
}

it("sends a picked OpenCode built-in that takes no argument without the pick's space", async () => {
  expect(await pickAndSend("opencode", "/ne")).toEqual(["/new"]);
});

it.each([
  // OpenCode's own menu only types these with their space, which lets Enter send them
  ["an OpenCode project command", "opencode", "/hel", "/hello "],
  ["an OpenCode built-in that takes an argument", "opencode", "/ren", "/rename "],
  ["an OpenCode server command marked builtin", "opencode", "/rev", "/review "],
  ["another agent's built-in", "claude", "/ne", "/new "],
])("keeps the space of %s", async (_name, agent, typed, expected) => {
  expect(await pickAndSend(agent, typed)).toEqual([expected]);
});

it.each([
  ["pi", 1],
  // gentle-shell runs pi under its own name (#4198): pi's skill syntax, whatever herdr labels the pane
  ["gentle-shell", 1],
  ["opencode", 0],
])("keeps the slash menu open past `/skill:` as %s's syntax does", async (agent, rows) => {
  await page.render(<Composer paneId={pane} agent={agent} agentStatus="idle" connected autoFocus={false} onSend={() => true} onAbort={() => {}} onUploadImage={async () => ""} />);
  await type("/skill:");
  expect(page.container.querySelectorAll('button[role="option"]').length).toBe(rows);
});

it("sends a pick the user changed afterwards as typed, trailing space and all", async () => {
  expect(await pickAndSend("opencode", "/ne", "/new  ")).toEqual(["/new  "]);
  await page.render(null);
  const sent: unknown[][] = [];
  await page.render(<Composer paneId={pane} agent="opencode" agentStatus="idle" connected autoFocus={false} onSend={(...args) => { sent.push(args); return true; }} onAbort={() => {}} onUploadImage={async () => ""} />);
  await type("/new ");
  await enter();
  expect(sent.map((call) => call[0])).toEqual(["/new "]);
});

it("forgets a pick once it is sent: the same words typed by hand later go as typed", async () => {
  const sent: unknown[][] = [];
  await page.render(<Composer paneId={pane} agent="opencode" agentStatus="idle" connected autoFocus={false} onSend={(...args) => { sent.push(args); return true; }} onAbort={() => {}} onUploadImage={async () => ""} />);
  await type("/ne");
  await enter();
  await enter();
  await type("/new ");
  await enter();
  expect(sent.map((call) => call[0])).toEqual(["/new", "/new "]);
});
