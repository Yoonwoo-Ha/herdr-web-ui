import { afterEach, beforeEach, expect, it, mock } from "bun:test";
import { act } from "react";
import type { Page } from "../lib/page.fixture.ts";
import { openComposerPage } from "./Composer.fixture.ts";
import { Composer, type ComposerProps } from "./Composer.tsx";
import { type Settings, DEFAULT_SETTINGS } from "../lib/settings-model.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { withPausedPc } from "../lib/relay/pausedPc.fixture.ts";
import { replyComments, replyCommentsKey } from "../lib/replyComments.ts";
import { getTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";
import type { SlashCommand } from "../../../../packages/protocol/protocol.ts";

// the parts drawn around the box: the menus, the note and its actions, quick replies, the suggestion chip, the status row
const pane = "parts-pane", draftKey = `ovis:composer-draft:${pane}`;
const COMMANDS: SlashCommand[] = [
  { name: "new", description: "Start over. Then more.", source: "builtin" },
  { name: "hello", description: "a project command", source: "project" },
  { name: "mine", description: "a user command", source: "user" },
  { name: "tidy", description: "a skill of yours", source: "skill", origin: "user" },
  { name: "lint", description: "a plugin's skill", source: "skill", origin: "plugin" },
  { name: "docs", description: "an at skill", source: "skill", trigger: "@" },
];
let page: Page;
let settings: Settings;

beforeEach(() => {
  settings = { ...DEFAULT_SETTINGS, showUsage: false };
  page = openComposerPage({ commands: COMMANDS, settings: () => settings });
  composerDrafts.set(draftKey, "", "replace");
});

afterEach(async () => {
  await page.close();
  composerDrafts.set(draftKey, "", "replace");
  mock.restore();
});

const box = () => page.one<HTMLTextAreaElement>("textarea.composer-text");
const all = (selector: string) => [...page.container.querySelectorAll<HTMLElement>(selector)];
const texts = (selector: string) => all(selector).map((element) => element.textContent);
async function key(name: string): Promise<void> {
  await act(async () => {
    const field = box();
    const event = new page.window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, keyCode: name === "Enter" ? 13 : 0 });
    Reflect.apply(field.dispatchEvent, field, [event]);
  });
}
async function click(element: HTMLElement): Promise<void> {
  await act(async () => { element.click(); });
}
function props(overrides: Partial<ComposerProps> = {}): ComposerProps {
  return { paneId: pane, agent: "claude", agentStatus: "idle", connected: true, autoFocus: false, onSend: () => true, onAbort() {}, onUploadImage: async () => "", ...overrides };
}

it("lists a bare slash's commands under their source's heading, in the groups' order, the first one chosen", async () => {
  await page.render(<Composer {...props()} />);
  await page.type(box(), "/");
  expect(texts(".composer-menu .menu-heading")).toEqual(["Built in", "User", "Project", "Your skills", "Plugin skills"]);
  expect(texts(".composer-menu .menu-item-main")).toEqual(["/new", "/mine", "/hello", "/tidy", "/lint"]);
  // a grouped row says no source of its own; its description is cut to the first sentence
  expect(texts(".composer-menu .menu-item-hint")[0]).toBe("Start over");
  // a skill has the book; its heading says whose it is, and a screen reader hears it in the row
  const skill = all(".composer-menu .menu-item")[3]!;
  expect(skill.getAttribute("aria-label")).toBe("/tidy, a skill of yours, Your skill");
  expect(all(".composer-menu .menu-item").map((row) => row.querySelector("svg.lucide-book-open") !== null)).toEqual([false, false, false, true, true]);
  expect(texts(".composer-menu .composer-menu-source")).toEqual([]);
  expect(all('[role="option"]').map((row) => row.getAttribute("aria-selected"))).toEqual(["true", "false", "false", "false", "false"]);
  expect(box().getAttribute("aria-expanded")).toBe("true");
  expect(box().getAttribute("aria-activedescendant")).toBe(`composer-menu-${pane}-0`);
  expect(page.container.querySelector(".composer-menu-list")?.getAttribute("aria-label")).toBe("Slash commands");
});

it("moves the choice with the arrow keys and inserts the chosen command", async () => {
  await page.render(<Composer {...props()} />);
  await page.type(box(), "/");
  await key("ArrowDown");
  await key("ArrowDown");
  expect(box().getAttribute("aria-activedescendant")).toBe(`composer-menu-${pane}-2`);
  expect(all('[role="option"]')[2]?.getAttribute("aria-selected")).toBe("true");
  await key("ArrowUp");
  await key("Enter");
  expect(box().value).toBe("/mine ");
  expect(all(".composer-menu")).toHaveLength(0);
});

it("names a filtered row's source after its description, a built-in one's for a screen reader only, and a click picks that row", async () => {
  await page.render(<Composer {...props()} />);
  await page.type(box(), "/hel");
  expect(texts(".composer-menu .menu-heading")).toEqual([]);
  expect(texts(".composer-menu .menu-item-hint")).toEqual(["a project command"]);
  expect(texts(".composer-menu .composer-menu-source")).toEqual(["Project"]);
  await page.type(box(), "/new");
  expect(texts(".composer-menu .menu-item-main")).toEqual(["/new"]);
  expect(texts(".composer-menu .menu-item-hint")).toEqual(["Start over"]);
  expect(texts(".composer-menu .composer-menu-source")).toEqual([]);
  expect(all(".composer-menu .menu-item").map((row) => row.getAttribute("aria-label"))).toEqual(["/new, Start over, Built in"]);
  await page.type(box(), "/hel");
  await click(all(".composer-menu .menu-item")[0]!);
  expect(box().value).toBe("/hello ");
});

it("says at a filtered skill's end where it comes from, unless a plugin skill's name does", async () => {
  await page.close();
  const skill = (name: string, origin: SlashCommand["origin"]): SlashCommand => ({ name, description: "", source: "skill", origin });
  page = openComposerPage({ commands: [skill("sk-mine", "user"), skill("sk-repo", "project"), skill("sk-agent", "bundled"), skill("sk-kit", "plugin"), skill("sk:kit", "plugin"), skill("skill:sk", "plugin")], settings: () => settings });
  await page.render(<Composer {...props()} />);
  await page.type(box(), "/sk");
  const rows = all(".composer-menu .menu-item").map((row) => [row.querySelector(".menu-item-main")?.textContent, row.querySelector(".composer-menu-source")?.textContent, row.getAttribute("aria-label")]);
  expect(rows).toEqual([
    ["/sk-agent", "Built in", "/sk-agent, Built-in skill"],
    ["/sk-kit", "Plugins", "/sk-kit, Plugin skill"],
    ["/sk-mine", "User", "/sk-mine, Your skill"],
    ["/sk-repo", "Project", "/sk-repo, Project skill"],
    ["/sk:kit", undefined, "/sk:kit, Plugin skill"],
    // some agents write skill: before every skill's name, which names no plugin
    ["/skill:sk", "Plugins", "/skill:sk, Plugin skill"],
  ]);
  expect(all(".composer-menu .menu-item svg.lucide-book-open")).toHaveLength(6);
});

it("closes the menu with its close button and with Escape, and says when no command matches", async () => {
  await page.render(<Composer {...props()} />);
  await page.type(box(), "/");
  await click(page.one<HTMLButtonElement>(".composer-menu-close"));
  expect(all(".composer-menu")).toHaveLength(0);
  await page.type(box(), "/n");
  expect(all(".composer-menu")).toHaveLength(1);
  await key("Escape");
  expect(all(".composer-menu")).toHaveLength(0);
  await page.type(box(), "/zzz");
  expect(texts(".composer-menu .menu-heading")).toEqual(["Slash commands"]);
  expect(page.one(".composer-menu [role=\"status\"]").textContent).toBe("No command matches. Keep typing, or change the word.");
});

it("lists a pane's @ skills under Skills, typed with their @", async () => {
  await page.render(<Composer {...props({ agent: "opencode" })} />);
  await page.type(box(), "@");
  expect(page.container.querySelector(".composer-menu-list")?.getAttribute("aria-label")).toBe("Skills and files");
  expect(texts(".composer-menu .menu-heading")).toEqual(["Skills"]);
  expect(texts(".composer-menu .menu-item-main")).toEqual(["@docs"]);
  await key("Enter");
  expect(box().value).toBe("@docs ");
});

it("offers Send it and Clear it and send for a draft the terminal holds, each sending as it says", async () => {
  const sent: unknown[][] = [];
  const held = { note: "Not sent: the terminal's box holds “draft”.", draft: "draft" };
  await page.render(<Composer {...props({ onSend: (...args) => { sent.push(args); return sent.length === 1 ? held : true; } })} />);
  await page.type(box(), "hello");
  await key("Enter");
  expect(page.one(".composer-note").getAttribute("role")).toBe("alert");
  expect(page.one(".composer-note-text").textContent).toBe(held.note);
  expect(texts(".composer-note-action")).toEqual(["Send it", "Clear it and send"]);
  await click(all(".composer-note-action")[0]!);
  expect(sent[1]).toEqual(["draft", "draft"]);
  expect(all(".composer-note")).toHaveLength(0);
  composerDrafts.set(draftKey, "", "replace");
});

it("sends over a draft the user asked to clear", async () => {
  const sent: unknown[][] = [];
  const held = { note: "Not sent: the terminal's box holds “draft”.", draft: "draft" };
  await page.render(<Composer {...props({ onSend: (...args) => { sent.push(args); return sent.length === 1 ? held : true; } })} />);
  await page.type(box(), "hello");
  await key("Enter");
  await click(all(".composer-note-action")[1]!);
  expect(sent[1]).toEqual(["hello", "draft", false]);
  expect(box().value).toBe("");
});

it("offers Send anyway for a box it could not tell empty", async () => {
  const sent: unknown[][] = [];
  const unsure = { note: "Not sent: the box may not be empty.", anyway: true as const };
  await page.render(<Composer {...props({ onSend: (...args) => { sent.push(args); return sent.length === 1 ? unsure : true; } })} />);
  await page.type(box(), "hello");
  await key("Enter");
  expect(texts(".composer-note-action")).toEqual(["Send anyway"]);
  await click(page.one<HTMLButtonElement>(".composer-note-action"));
  expect(sent[1]).toEqual(["hello", undefined, true]);
});

it("offers Send it and Take it back for a message pasted with its Enter withheld, keeping it here until it goes", async () => {
  const sent: unknown[][] = [];
  const withheld = { note: "Not sent yet: Enter was held back.", withheld: "hello" };
  const changed = { note: "Nothing was pressed: the box changed.", withheld: "hello" };
  const answers: unknown[] = [withheld, changed, true, true];
  await page.render(<Composer {...props({ onSend: (...args) => { sent.push(args); return answers[sent.length - 1] as boolean; } })} />);
  await page.type(box(), "hello");
  await key("Enter");
  expect(page.one(".composer-note-text").textContent).toBe(withheld.note);
  expect(texts(".composer-note-action")).toEqual(["Send it", "Take it back"]);
  expect(box().value).toBe("hello");
  await click(all(".composer-note-action")[0]!);
  expect(sent[1]).toEqual(["hello", undefined, false, false, false, false, "send"]);
  expect(page.one(".composer-note-text").textContent).toBe(changed.note);
  expect(box().value).toBe("hello");
  await click(all(".composer-note-action")[1]!);
  expect(sent[2]).toEqual(["hello", undefined, false, false, false, false, "take_back"]);
  expect(all(".composer-note")).toHaveLength(0);
  expect(box().value).toBe("hello");
  await key("Enter");
  expect(sent[3]).toEqual(["hello", undefined, false]);
  expect(box().value).toBe("");
});

it("sends a withheld message with Send it and empties the box, and acts on the message pasted, never on an edit or a command here", async () => {
  const sent: unknown[][] = [];
  const withheld = (text: string) => ({ note: "Not sent yet: Enter was held back.", withheld: text });
  await page.render(<Composer {...props({ onSend: (...args) => { sent.push(args); return args.length < 7 ? withheld(args[0] as string) : true; } })} />);
  await page.type(box(), "hello");
  await key("Enter");
  await click(all(".composer-note-action")[0]!);
  expect(sent[1]).toEqual(["hello", undefined, false, false, false, false, "send"]);
  expect(box().value).toBe("");
  expect(all(".composer-note")).toHaveLength(0);
  await page.type(box(), "hi");
  await key("Enter");
  await page.type(box(), "/btw new question");
  await click(all(".composer-note-action")[0]!);
  expect(sent[3]).toEqual(["hi", undefined, false, false, false, false, "send"]);
  expect(box().value).toBe("/btw new question");
  composerDrafts.set(draftKey, "", "replace");
});

it("leaves a withheld message with comments in the composer for the user to check in Terminal", async () => {
  const comments = replyCommentsKey(pane);
  const sent: string[] = [];
  await page.render(<Composer {...props({ onSend: text => { sent.push(text); return { note: "Withheld", withheld: text }; } })} />);
  await act(async () => { replyComments.add(comments, "quote", "my comment"); });
  await click(page.one(".composer-send"));
  expect(sent).toEqual(["> quote\nmy comment"]);
  expect(page.one(".composer-note-text").textContent).toContain("Check the terminal");
  expect(texts(".composer-note-action")).toEqual([]);
  expect(replyComments.read(comments)).toHaveLength(1);
  expect(box().value).toBe("");
});

it("sending a withheld quick reply leaves a matching draft alone", async () => {
  settings = { ...settings, showQuickReplies: true, quickReplies: ["yes"] };
  await page.render(<Composer {...props({ onSend: (text, ...args) => args.length < 6 ? { note: "Withheld", withheld: text } : true })} />);
  await page.type(box(), "yes");
  await click(page.one(".composer-quick-reply"));
  await click(all(".composer-note-action")[0]!);
  expect(box().value).toBe("yes");
  expect(all(".composer-note")).toHaveLength(0);
});

it("acts on a withheld quick reply, putting it back here only over an empty box", async () => {
  settings = { ...settings, showQuickReplies: true, quickReplies: ["yes"] };
  const sent: unknown[][] = [];
  await page.render(<Composer {...props({ onSend: (...args) => { sent.push(args); return args.length < 7 ? { note: "Not sent yet.", withheld: args[0] as string } : true; } })} />);
  await click(page.one(".composer-quick[role=\"group\"] .composer-quick-reply"));
  await click(all(".composer-note-action")[1]!);
  expect(sent[1]).toEqual(["yes", undefined, false, false, false, false, "take_back"]);
  expect(box().value).toBe("yes");
  await page.type(box(), "my own words");
  await click(page.one(".composer-quick[role=\"group\"] .composer-quick-reply"));
  await click(all(".composer-note-action")[1]!);
  expect(box().value).toBe("my own words");
  expect(page.one(".composer-note-text").textContent).toBe("Taken back from Claude Code's input box: “yes”");
  await click(page.one(".composer-quick[role=\"group\"] .composer-quick-reply"));
  await click(all(".composer-note-action")[0]!);
  expect(sent.at(-1)).toEqual(["yes", undefined, false, false, false, false, "send"]);
  expect(box().value).toBe("my own words");
  composerDrafts.set(draftKey, "", "replace");
});

it("sends a quick reply as it reads, and fills the box from the suggestion chip", async () => {
  settings = { ...settings, showQuickReplies: true, quickReplies: ["yes", " ", "no"], suggestionChip: true };
  const sent: unknown[][] = [];
  await page.render(<Composer {...props({ suggestion: "run the tests", onSend: (...args) => { sent.push(args); return true; } })} />);
  expect(page.one(".composer-quick[role=\"group\"]").getAttribute("aria-label")).toBe("Quick replies");
  expect(texts(".composer-quick[role=\"group\"] .composer-quick-reply")).toEqual(["yes", "no"]);
  await click(all(".composer-quick[role=\"group\"] .composer-quick-reply")[1]!);
  expect(sent).toEqual([["no"]]);
  expect(page.one(".composer-suggestion").textContent).toBe("↹ run the tests");
  await click(page.one<HTMLButtonElement>(".composer-suggestion"));
  expect(box().value).toBe("run the tests");
  expect(all(".composer-suggestion")).toHaveLength(0);
});

it("says why nothing is sent in a window that lost its place at the PC, not that it is reconnecting", async () => {
  const before = getTransport();
  try {
    setTransport({ ...before, unreached: "places" });
    await page.render(<Composer {...props({ connected: false, connectedBefore: true })} />);
    expect(box().placeholder).toBe("Open in too many windows");
    await page.type(box(), "hi");
    expect(page.one(".composer-status-hint").textContent).toBe("· Open in too many windows");
  } finally { setTransport(before); }
});

it("says so too of another PC, whose connection is its own", async () => {
  await withPausedPc(async (machineId) => {
    await page.render(<MachineContext value={machineId}><Composer {...props({ connected: false, connectedBefore: true })} /></MachineContext>);
    expect(box().placeholder).toBe("Open in too many windows");
    await page.render(<Composer key="own" {...props({ connected: false, connectedBefore: true })} />);
    expect(box().placeholder).toBe("Reconnecting…");
  });
});

it("draws the status row: the offline sentence, plan mode, the tasks count, and Stop while a turn runs", async () => {
  await page.render(<Composer {...props({ connected: false })} />);
  const status = () => page.one(".composer-status");
  expect(status().dataset.offline).toBe("");
  expect(box().placeholder).toBe("Connecting…");
  expect(all(".composer-status-hint")).toHaveLength(0);
  await page.type(box(), "hi");
  expect(page.one(".composer-status-hint").textContent).toBe("· Connecting…");
  expect(status().dataset.hint).toBe("offline");
  await page.type(box(), "");
  await page.render(<Composer {...props({ agentStatus: "working", backgroundTasks: 2, metadata: { permission_mode: "plan" } as NonNullable<ComposerProps["metadata"]> })} />);
  expect(status().dataset.offline).toBeUndefined();
  expect(status().dataset.status).toBe("working");
  expect(page.one(".composer-mode.is-text").textContent).toBe("·Plan mode");
  expect(page.one(".composer-task-count").textContent).toBe("2 background tasks");
  expect(page.one(".composer-pill").classList.contains("is-bare")).toBe(true);
  expect(all(".composer-stop")).toHaveLength(1);
  await page.type(box(), "more");
  expect(all(".composer-stop")).toHaveLength(0);
  expect(page.one<HTMLButtonElement>(".composer-send").disabled).toBe(false);
});

it("applies the explicit chat font-family utility to both the message box and its measuring copy", async () => {
  await page.render(<Composer {...props()} />);
  for (const selector of ["textarea.composer-text", "textarea.composer-measure"]) {
    const field = page.one<HTMLTextAreaElement>(selector);
    expect(field.classList.contains("[font-family:var(--font-chat,var(--font-ui))]")).toBe(true);
    expect(field.classList.contains("font-[var(--font-chat,var(--font-ui))]")).toBe(false);
  }
});

it("announces the same failure, background wait and unknown status as the pane", async () => {
  for (const [input, state, word] of [
    [{ turnFailed: true }, "failed", "Failed"],
    [{ turnFailed: true, backgroundWait: true }, "waiting", "Background"],
    [{ turnFailed: true, agentStatus: "blocked" }, "blocked", "Needs you"],
    [{ agentStatus: "paused" }, "unknown", "Status unknown"],
    [{ agentStatus: "idle" }, "idle", "Ready"],
  ] as const) {
    await page.render(<Composer {...props(input)} />);
    expect(page.one(".composer-status").dataset.status).toBe(state);
    expect(page.one(".composer-status strong").textContent).toBe(word);
  }
});
