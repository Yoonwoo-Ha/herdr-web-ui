import { afterEach, beforeEach, describe, expect, it, spyOn, type Mock } from "bun:test";
import * as herdr from "../../herdr/client.ts";
import { codexFreshSession } from "./codex-self-bind.ts";
import type { SelfReport } from "./codex-self-report.ts";

// local patch 15: a Codex on herdr-core reports itself (OSC 7577), and codexFreshSession decides on that report and the
// screen alone, with no store asked: what the screen is read as decides whether an empty chat is shown in its place.
const header = ["  >_ OpenAI Codex (v0.177.4)", "     ~/projects/demo"];
// the card /status draws (codex-rs/tui status snapshots): it starts with the banner a session header has
const card = ["  >_ OpenAI Codex (v0.177.4)", "", "  Visit https://chatgpt.com/codex/settings/usage for up-to-date", "  information on rate limits and credits", "",
  "  Model:           gpt-6-luna (reasoning high)", "  Directory:       ~/projects/demo", "", "  Token usage:     1.2K total  (800 input + 400 output)",
  "  Context window:  100% left (1.2K used / 272K)"];
const notices = ["⚠ Heads up, you have less than 25% of your weekly limit left. Run /status for a breakdown.", "",
  "                    ⚠ weekly limit: 14% left · resets at 10:10 AM on 22 Dec · /status"];
const composer = ["", "› Ask Codex to do anything", "", "  GPT-6-Luna high · ~/projects/demo · Context 100% left · weekly 14% left", "  ← for agents · ? for shortcuts"];
const conversation = ["› fix the build", "", "• Fixed: the import was missing.", ""];
const screen = (...parts: string[][]) => parts.flat().join("\n");

let argv = ["codex"];
let rpc: Mock<typeof herdr.herdrRpc> | undefined;
beforeEach(() => {
  rpc = spyOn(herdr, "herdrRpc").mockImplementation(async (method: string) =>
    (method === "pane.process_info" ? { process_info: { foreground_processes: [{ pid: process.pid, argv }] } } : {}) as never);
});
afterEach(() => { rpc?.mockRestore(); argv = ["codex"]; });

const fresh = (text: string, report: SelfReport) => codexFreshSession("codex-self", ["/tmp/project"], undefined, text, async () => report);

describe("local 15R: a new session told by its own report and its screen", () => {
  it("shows a new session's empty chat: a TUI started on nothing, or a /new under a conversation, with Codex's usage notices or not", async () => {
    for (const text of [screen(header, composer), screen(header, [""], notices, composer)]) expect(await fresh(text, { kind: "none" })).toStartWith("unwritten:codex:codex-self:");
    for (const text of [screen(conversation, header, composer), screen(conversation, header, [""], notices, composer)]) {
      expect(await fresh(text, { kind: "cleared", time: 1 })).toStartWith("unwritten:codex:codex-self:");
      // a /new seen under a conversation is told only by Codex's clear
      expect(await fresh(text, { kind: "none" })).toBeNull();
    }
    // /status in that new session, nothing said yet: its own header above the card
    expect(await fresh(screen(header, [""], card, composer), { kind: "none" })).toStartWith("unwritten:codex:codex-self:");
    expect(await fresh(screen(conversation, header, [""], card, [""], notices, composer), { kind: "cleared", time: 1 })).toStartWith("unwritten:codex:codex-self:");
  });

  it("shows none for a /status card alone, the conversation it was drawn under scrolled away above the screen", async () => {
    for (const text of [screen(card, composer), screen(card, [""], notices, composer)]) {
      expect(await fresh(text, { kind: "none" })).toBeNull();
      expect(await fresh(text, { kind: "cleared", time: 1 })).toBeNull();
    }
    // nor for the card under a conversation whose own header is still on screen
    expect(await fresh(screen(header, [""], conversation, card, composer), { kind: "none" })).toBeNull();
  });

  it("shows none for a resumed conversation, a reported thread, a held report or a context no longer whole", async () => {
    argv = ["codex", "resume", "0193a1b2-0000-7000-8000-000000000001"];
    expect(await fresh(screen(header, composer), { kind: "none" })).toBeNull();
    argv = ["codex"];
    expect(await fresh(screen(header, composer), { kind: "thread", thread: "0193a1b2-0000-7000-8000-000000000001", time: 1 })).toBeNull();
    expect(await fresh(screen(header, composer), { kind: "hold", why: "read" })).toBeNull();
    expect(await fresh(screen(header, composer).replace("Context 100% left", "Context 99% left"), { kind: "none" })).toBeNull();
    expect(await fresh(screen(header, conversation, composer), { kind: "none" })).toBeNull();
  });
});
