import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InteractivePrompt } from "../../../packages/protocol/protocol.ts";
import { agentPickerOwnsScreen, parseFallbackPrompt } from "../dialogs/fallback.ts";
import { registry } from "../dialogs/registry.ts";
import { listenAsHerdr } from "./prompt-socket.fixture.ts";
import { handlePromptRequest } from "./prompt.ts";
import * as recordCards from "./record-cards.ts";
import * as agy from "./agy-selection.ts";

// `front`: the pane's foreground process when it is the terminal's first program (pid 4100, its own group's leader)
// `automatic`: per key or text write, whether it was asked as automatic input (no person's draft for herdr-core)
interface Pane { agent: string; screen: string; sent: string[]; automatic: boolean[]; front?: string[]; onRead?: () => void }

async function withPane(agent: string, status: string, screen: string, run: (pane: Pane) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "herdr-fallback-answer-"));
  const path = join(root, "herdr.sock");
  const pane: Pane = { agent, screen, sent: [], automatic: [] };
  const stopHerdr = await listenAsHerdr(path, (request, answer) => {
    if (request.method === "session.snapshot") return answer({ snapshot: { panes: [{ pane_id: "p_1", agent: pane.agent, agent_status: status }], layouts: [] } });
    if (request.method === "pane.read") { pane.onRead?.(); return answer({ read: { text: pane.screen } }); }
    if (request.method === "pane.process_info") return answer({ process_info: { shell_pid: 4100, foreground_process_group_id: pane.front ? 4100 : 4545, foreground_processes: pane.front ? [{ pid: 4100, name: pane.front[0]!.replace(/^-/, ""), argv: pane.front }] : [] } });
    if (request.method === "pane.get") return answer({ pane: { pane_id: "p_1" } });
    if (request.method === "agent.get") return answer({ agent: {} });
    if (request.method !== "pane.send_keys" && request.method !== "pane.send_text") throw new Error(`unexpected fixture RPC: ${request.method}`);
    pane.sent.push(...(request.params.keys ?? [`text:${request.params.text}`]));
    pane.automatic.push(request.params.automatic === true);
    answer({});
  });
  const owner = agent === "agy" ? spyOn(agy, "agySelection").mockResolvedValue("first") : undefined;
  try { await run(pane); } finally {
    owner?.mockRestore();
    stopHerdr();
    rmSync(root, { recursive: true, force: true });
  }
}

async function card(): Promise<InteractivePrompt | null> {
  const url = new URL("http://127.0.0.1/api/pane/prompt?pane_id=p_1");
  return ((await (await handlePromptRequest(new Request(url), url, {}))!.json()) as { prompt: InteractivePrompt | null }).prompt;
}

async function answer(promptId: string, choice: { option_index: number } | { custom_text: string }, signal?: AbortSignal, beforeKey?: () => Promise<void>): Promise<{ status: number; code?: string | undefined }> {
  const url = new URL("http://127.0.0.1/api/pane/prompt/answer");
  const response = (await handlePromptRequest(new Request(url, { method: "POST", signal: signal ?? null, body: JSON.stringify({ pane_id: "p_1", prompt_id: promptId, ...choice }) }), url, { beforeKey }))!;
  const body = await response.json() as { error?: { code: string } };
  return { status: response.status, code: body.error?.code };
}

const labels = (prompt: InteractivePrompt) => prompt.options.map((option) => option.label);

// Agents with no reader of their own get the fallback card, and its answer was always refused: the read before the
// key had no screen to compare (readKnownPrompt reads none for them), and what they redraw while the prompt waits
// (Copilot's logo and timer, Grok's status line) changed the id every second. Recorded on Copilot 1.0.109, Grok
// 1.0.77 and Antigravity 1.5.6.
const recorded = (name: string): string => readFileSync(new URL(`../fixtures/${name}.txt`, import.meta.url), "utf8");

test.each([false, true])("answers a Copilot option only while the same ask_user call is live (replaced: %p)", async replaced => {
  const screen = recorded("copilot-1.0.109-ask-32s");
  let id = "session\0first";
  using _calls = spyOn(recordCards, "recordRequest").mockImplementation(async (_pane, source) =>
    source === "copilot-question" ? { id, command: JSON.stringify(["Which color?", ["red", "blue"]]), unchanged: () => !replaced || id.endsWith("first"), stillForeground: async () => true, foregroundUnchanged: () => true } : null);
  await withPane("copilot", "blocked", screen, async pane => {
    const prompt = (await card())!;
    expect(labels(prompt)).toEqual(["red", "blue", "Decline", "Cancel"]);
    pane.onRead = () => {
      if (pane.sent.includes("down")) {
        pane.screen = screen.replace(" ❯ red", "   red").replace("   blue", " ❯ blue");
        if (replaced) id = "session\0second";
      }
    };
    expect((await answer(prompt.id, { option_index: 1 })).status).toBe(replaced ? 409 : 200);
    expect(pane.sent).toEqual(replaced ? ["down"] : ["down", "enter"]);
  });
});

test("cancels a Copilot question from its card with the panel's own Esc", async () => {
  const screen = recorded("copilot-1.0.109-ask-32s");
  using _calls = spyOn(recordCards, "recordRequest").mockImplementation(async (_pane, source) =>
    source === "copilot-question" ? { id: "session\0ask", command: JSON.stringify(["Which color?", ["red", "blue"]]), unchanged: () => true, stillForeground: async () => true, foregroundUnchanged: () => true } : null);
  await withPane("copilot", "blocked", screen, async pane => {
    const prompt = (await card())!;
    expect((await answer(prompt.id, { option_index: 3 })).status).toBe(200);
    expect(pane.sent).toEqual(["esc"]);
  });
});

// 1.0.121 draws the field's description under its title, above the choices (recorded with BYOK on a VM, #5431)
test.each([
  ["picks Blue", "Blue", ["down", "enter"]],
  ["declines with ctrl+d", "Decline", ["ctrl+d"]],
  ["cancels with Esc", "Cancel", ["esc"]],
])("answers Copilot 1.0.121's question card: %s", async (_what, label, keys) => {
  const screen = recorded("copilot-1.0.121-ask");
  using _calls = spyOn(recordCards, "recordRequest").mockImplementation(async (_pane, source) =>
    source === "copilot-question" ? { id: "session\0ask", command: JSON.stringify(["Pick a color", ["Red", "Blue"]]), unchanged: () => true, stillForeground: async () => true, foregroundUnchanged: () => true } : null);
  await withPane("copilot", "blocked", screen, async pane => {
    const prompt = (await card())!;
    expect(prompt.fallback).toBeFalsy();
    expect(prompt).toMatchObject({ title: "Pick a color", question: "Pick a color", body: "Choose Red or Blue, or type your own", custom_option_index: null });
    expect(labels(prompt)).toEqual(["Red", "Blue", "Decline", "Cancel"]);
    pane.onRead = () => {
      if (pane.sent.includes("down")) pane.screen = screen.replace(" ❯ Red", "   Red").replace("   Blue", " ❯ Blue");
    };
    expect((await answer(prompt.id, { option_index: labels(prompt).indexOf(label) })).status).toBe(200);
    expect(pane.sent).toEqual(keys);
  });
});

// a field with a default marks it "✓ Red" once the cursor leaves it: the move to Blue is that redraw (recorded, 1.0.121)
test("answers Copilot 1.0.121's question whose default is marked once the cursor leaves it", async () => {
  const screen = recorded("copilot-1.0.121-ask-default");
  const moved = recorded("copilot-1.0.121-ask-default-moved");
  expect(moved).toContain(" ✓ Red\n ❯ Blue");
  using _calls = spyOn(recordCards, "recordRequest").mockImplementation(async (_pane, source) =>
    source === "copilot-question" ? { id: "session\0ask", command: JSON.stringify(["Pick a color", ["Red", "Blue"]]), unchanged: () => true, stillForeground: async () => true, foregroundUnchanged: () => true } : null);
  await withPane("copilot", "blocked", moved, async pane => {
    expect(labels((await card())!)).toEqual(["Red", "Blue", "Decline", "Cancel"]);
    pane.screen = screen;
    const prompt = (await card())!;
    pane.onRead = () => { if (pane.sent.includes("down")) pane.screen = moved; };
    expect((await answer(prompt.id, { option_index: 1 })).status).toBe(200);
    expect(pane.sent).toEqual(["down", "enter"]);
  });
});

test.each(["cursor", "completion", "foreground", "post-lookup-cursor", "post-lookup-foreground"] as const)("rejects a Copilot %s change during the last screen read before Enter", async change => {
  const screen = recorded("copilot-1.0.109-ask-32s");
  let open = true;
  let binding = "first";
  using _calls = spyOn(recordCards, "recordRequest").mockImplementation(async (_pane, source) => {
    const found = binding;
    return source === "copilot-question" && open ? { id: `${binding}\0ask`, command: JSON.stringify(["Which color?", ["red", "blue"]]),
      unchanged: () => open, stillForeground: async () => binding === found, foregroundUnchanged: () => binding === found } : null;
  });
  await withPane("copilot", "blocked", screen, async pane => {
    const prompt = (await card())!;
    let reads = 0;
    const beforeKey = async () => {
      pane.onRead = () => {
        if (++reads !== (change.startsWith("post-lookup-") ? 4 : 3)) return;
        if (change === "completion") open = false;
        else if (change.endsWith("foreground")) binding = "second";
        else pane.screen = screen.replace(" ❯ red", "   red").replace("   blue", " ❯ blue");
      };
    };
    expect((await answer(prompt.id, { option_index: 0 }, undefined, beforeKey)).status).toBe(409);
    expect(reads).toBeGreaterThanOrEqual(3);
    expect(pane.sent).toEqual([]);
  });
});

test.each(["cursor", "options", "question", "identical-replacement", "move-identical-replacement", "no-generation"] as const)("refuses input if the connected Copilot lookup cannot confirm the selected panel: %s", async change => {
  const screen = recorded("copilot-1.0.109-ask-32s");
  await withPane("copilot", "blocked", screen, async pane => {
    let unchanged = true;
    using _calls = spyOn(recordCards, "recordRequest").mockImplementation(async (_pane, source) =>
      source !== "copilot-question" ? null : { id: "session\0ask", command: JSON.stringify(["Which color?", ["red", "blue"]]), unchanged: () => true,
        foregroundUnchanged: change === "no-generation" ? undefined : () => unchanged,
        stillForeground: async () => {
          await Promise.resolve();
          if (change === "cursor") pane.screen = screen.replace(" ❯ red", "   red").replace("   blue", " ❯ blue");
          if (change === "options") pane.screen = screen.replace("   blue", "   green");
          if (change === "question") pane.screen = screen.replace("\n Which color?", "\n Which one?");
          if (change.endsWith("identical-replacement")) pane.onRead = () => { unchanged = false; };
          return true;
        } });
    expect((await answer((await card())!.id, { option_index: change === "move-identical-replacement" ? 1 : 0 })).status).toBe(409);
    expect(pane.sent).toEqual([]);
  });
});

test.each(["", "Type your answer...", "half finished"])("leaves Copilot Other to Terminal, including a placeholder-shaped draft (buffer: %j)", async buffer => {
  const screen = recorded("copilot-1.0.109-ask-32s");
  const rule = "─".repeat(100);
  const editor = screen.trimEnd().replace(" ❯ red", "   red").replace("   Other (type your answer)", " ❯ Other (type your answer below)")
    + `\n${rule}\n❯ ${buffer || "Type your answer..."}\n${rule}`;
  await withPane("copilot", "blocked", screen, async pane => {
    let confirmations = 0;
    using _calls = spyOn(recordCards, "recordRequest").mockImplementation(async (_pane, source) =>
      source !== "copilot-question" ? null : { id: "session\0ask", command: JSON.stringify(["Which color?", ["red", "blue"]]),
        unchanged: () => true, foregroundUnchanged: () => true, stillForeground: async () => {
          await Promise.resolve();
          confirmations++;
          pane.screen = editor;
          return true;
        } });
    const prompt = (await card())!;
    expect(labels(prompt)).toEqual(["red", "blue", "Decline", "Cancel"]);
    expect(prompt.custom_option_index).toBeNull();
    expect((await answer(prompt.id, { custom_text: "violet" })).status).toBe(400);
    expect((await answer(prompt.id, { option_index: 4 })).status).toBe(400);
    expect(confirmations).toBe(0);
    expect((await answer(prompt.id, { option_index: 0 })).status).toBe(409);
    expect(confirmations).toBe(1);
    expect(await card()).toBeNull(); // no fallback Enter or text box for an active editor
    expect((await answer(prompt.id, { custom_text: "violet" })).status).toBe(409);
    expect(pane.sent).toEqual([]);
  });
});

test.each([
  ["copilot", "copilot-1.0.109-trust-logo-a", "Do you trust the files in this folder?"],
  ["copilot", "copilot-1.0.109-ask-32s", "Which color?"],
  ["grok", "grok-1.0.77-ask", "┃  Option A or option B?"],
])("answers %s's fallback card on a screen that stands still (%s)", async (agent, name, question) => {
  await withPane(agent, "blocked", recorded(name), async (pane) => {
    const prompt = (await card())!;
    expect(prompt.fallback).toBe(true);
    expect(prompt.question).toBe(question);
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Enter") })).toEqual({ status: 200, code: undefined });
    expect(pane.sent).toEqual(["enter"]);
  });
});

// A card showing its record's command (record-cards.ts) answers that request only: the record is read again right
// before the key, and a request no longer open there (answered in the terminal meanwhile) takes no key
test.each([[200, true], [409, false]] as const)("a card read from Copilot's record answers with %i when its request is still open: %p", async (status, open) => {
  const turn = (JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/record-cards/copilot.json"), "utf8")) as { turns: { turn: string; screen: string; command: string }[] }).turns
    .find((recorded) => recorded.turn === "short-a1")!;
  const request = { id: "events.jsonl\0request-1", command: turn.command };
  let reads = 0;
  using _records = spyOn(recordCards, "recordRequest").mockImplementation(async () => (reads++ < 2 || open ? request : null));
  await withPane("copilot", "blocked", turn.screen, async (pane) => {
    const prompt = (await card())!;
    expect(prompt.body).toContain(turn.command);
    const result = await answer(prompt.id, { option_index: labels(prompt).indexOf("Yes") });
    expect(result.status).toBe(status);
    expect(pane.sent.length > 0).toBe(open);
    expect(reads).toBeGreaterThanOrEqual(3);
  });
});

test("answers agy's question through its reader, as a card of its options", async () => {
  await withPane("agy", "blocked", recorded("agy-1.5.6-ask"), async (pane) => {
    const prompt = (await card())!;
    expect(prompt.fallback).not.toBe(true);
    expect(prompt.question).toBe("Which file would you like to create?");
    expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
    expect(pane.sent).toEqual(["enter"]);
  });
});

// agy's last question can stay above a shell row shaped like its model footer once it exits or is suspended: the
// card is not offered while an idle shell holds the input, or its Enter would go to the shell (#3796)
test("offers no agy card, and sends no key, while an idle shell holds the pane under agy's last question", async () => {
  const ask = recorded("agy-1.5.6-ask");
  const stale = `${ask.trimEnd().split("\n").slice(0, -1).join("\n")}\n${" ".repeat(20)}cat notes \u00b7 high\n`;
  await withPane("agy", "blocked", stale, async (pane) => {
    const live = (await card())!;
    expect(live.question).toBe("Which file would you like to create?");
    pane.front = ["-zsh"];
    expect(await card()).toBeNull();
    expect((await answer(live.id, { option_index: 0 })).status).toBe(409);
    expect(pane.sent).toEqual([]);
  });
});

// an agy the terminal started as its first program (`exec agy`, a template) leads its own group as a shell would
test("keeps agy's card when agy is the terminal's first program", async () => {
  await withPane("agy", "blocked", recorded("agy-1.5.6-ask"), async (pane) => {
    pane.front = ["agy"];
    const prompt = (await card())!;
    expect(prompt.question).toBe("Which file would you like to create?");
    expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
    expect(pane.sent).toEqual(["enter"]);
  });
});

test.each([
  ["Copilot's waiting timer", "copilot", recorded("copilot-1.0.109-ask-32s"), recorded("copilot-1.0.109-ask-36s")],
  ["Copilot's animated logo", "copilot", recorded("copilot-1.0.109-trust-logo-a"), recorded("copilot-1.0.109-trust-logo-b")],
  ["Grok's status line", "grok", recorded("grok-1.0.77-ask"), recorded("grok-1.0.77-ask").replace("7.4s ⇣21.5k [stop]", "9.1s ⇣22.0k [stop]")],
])("keeps the card and takes its answer while %s redraws", async (_what, agent, before, after) => {
  expect(after).not.toBe(before);
  await withPane(agent, "blocked", before, async (pane) => {
    const prompt = (await card())!;
    pane.screen = after;
    expect((await card())!.id).toBe(prompt.id);
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Enter") })).toEqual({ status: 200, code: undefined });
    expect(pane.sent).toEqual(["enter"]);
  });
});

test.each([
  ["the question", "Which color?", "Which size?"],
  ["an option", "   blue", "   green"],
  ["a number that is no time", "Copilot v1.0.109", "Copilot v1.0.110"],
  ["the words of its waiting row", "○ Asking user Waiting for response", "○ Running shell Waiting for response"],
])("still refuses a Copilot answer when %s changed under the card", async (_what, from, to) => {
  const screen = recorded("copilot-1.0.109-ask-32s");
  expect(screen).toContain(from);
  await withPane("copilot", "blocked", screen, async (pane) => {
    const prompt = (await card())!;
    pane.screen = recorded("copilot-1.0.109-ask-36s").replace(from, to);
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Enter") })).toEqual({ status: 409, code: "prompt_changed" });
    expect(pane.sent).toEqual([]);
  });
});

test("reads drawing glyphs outside Copilot's banner logo as written", () => {
  const screen = recorded("copilot-1.0.109-ask-32s");
  const id = (option: string) => parseFallbackPrompt("copilot", screen.replace("   blue", `   ${option}`)).id;
  expect(id("./\u2588.txt")).not.toBe(id("./\u2591.txt"));
  expect(id("blue \u2588")).not.toBe(id("blue \u2591"));
});

// agy's tool approval answers by keys that grant or refuse: the same idle-shell gate as its question card
test("answers agy's approval card while agy holds the input, and offers none while an idle shell does", async () => {
  const short = (JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/record-cards/agy.json"), "utf8")) as { turns: { turn: string; screen: string }[] }).turns
    .find((recorded) => recorded.turn === "short-a1")!;
  await withPane("agy", "blocked", short.screen, async (pane) => {
    pane.front = ["-zsh"];
    expect(await card()).toBeNull();
    pane.front = ["agy"];
    const prompt = (await card())!;
    expect(prompt.kind).toBe("approval");
    expect(prompt.fallback).not.toBe(true);
    pane.front = ["-zsh"];
    expect((await answer(prompt.id, { option_index: 0 })).status).toBe(409);
    expect(pane.sent).toEqual([]);
    pane.front = ["agy"];
    const again = (await card())!;
    expect(again.kind).toBe("approval");
    expect(await answer(again.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
    expect(pane.sent).toEqual(["enter"]);
  });
});

// agy's record lookup copies its database and yields: a cursor moved in the terminal meanwhile must not take the Enter,
// which would commit an "always allow" row instead of the one-time approval the card was answered for
test("refuses Enter on agy's approval when the cursor moves during its record lookup", async () => {
  const short = (JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/record-cards/agy.json"), "utf8")) as { turns: { turn: string; screen: string; command: string }[] }).turns
    .find((recorded) => recorded.turn === "short-a1")!;
  const moved = short.screen.replace("> 1. Yes, run command", "  1. Yes, run command").replace("  2. Yes, and always allow in this", "> 2. Yes, and always allow in this");
  expect(moved).not.toBe(short.screen);
  const request = { id: "agy\0step-1", command: short.command };
  let onLookup: (() => void) | null = null;
  using _records = spyOn(recordCards, "recordRequest").mockImplementation(async () => { onLookup?.(); return request; });
  await withPane("agy", "blocked", short.screen, async (pane) => {
    pane.front = ["agy"];
    const prompt = (await card())!;
    expect(prompt.body).toBe(short.command);
    onLookup = () => { pane.screen = moved; };
    expect((await answer(prompt.id, { option_index: 0 })).status).toBe(409);
    expect(pane.sent).toEqual([]);
  });
});

// a menu that marks its selection with a filled block against a hollow one: the mark moving is another card, so an
// Enter read for one row never lands on the other (merge-pass review of #3730)
test.each([["\u2591", "\u2588"], ["\u2591\u2591", "\u2588\u2588"], ["\u28c0", "\u28ff"]])("still refuses an answer once a menu marked %s / %s moved its selection", async (hollow, filled) => {
  const menu = (marks: [string, string]) => `Remove the staging database?\n\n${marks[0]} Delete\n${marks[1]} Keep\n\n↑/↓ to move · enter to choose\n`;
  await withPane("copilot", "blocked", menu([hollow, filled]), async (pane) => {
    const prompt = (await card())!;
    pane.screen = menu([filled, hollow]);
    expect(parseFallbackPrompt("copilot", pane.screen).id).not.toBe(prompt.id);
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Enter") })).toEqual({ status: 409, code: "prompt_changed" });
    expect(pane.sent).toEqual([]);
  });
});

// maki and kimi blank the spinner frame of their recorded waiting rows only: two frames marking a menu's rows are its
// selection, so the mark moving is another card (#3795)
test.each(["maki", "kimi"])("still refuses %s's answer once a menu marked with two spinner frames moved its selection", async (agent) => {
  const menu = (marks: [string, string]) => `Remove the staging database?\n\n${marks[0]} Delete\n${marks[1]} Keep\n\n↑/↓ to move · enter to choose\n`;
  await withPane(agent, "blocked", menu(["\u280b", "\u280f"]), async (pane) => {
    const prompt = (await card())!;
    pane.screen = menu(["\u280f", "\u280b"]);
    expect(parseFallbackPrompt(agent, pane.screen).id).not.toBe(prompt.id);
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Enter") })).toEqual({ status: 409, code: "prompt_changed" });
    expect(pane.sent).toEqual([]);
  });
});

// selection marks beside a border or guide glyph, at a row's end, or two glyphs wide (merge-pass review of #3730): the
// mark moving is another card for any agent, so an Enter read for one row never lands on the other
const SWAPPED_MARKS: [string, [string, string], [string, string]][] = [
  ["a heavy rule", ["\u2503 \u2588 Delete", "\u2503 \u2591 Keep"], ["\u2503 \u2591 Delete", "\u2503 \u2588 Keep"]],
  ["a double frame", ["\u2551 \u2588 Delete \u2551", "\u2551 \u2591 Keep \u2551"], ["\u2551 \u2591 Delete \u2551", "\u2551 \u2588 Keep \u2551"]],
  ["a tree guide", ["\u251c \u2588 Delete", "\u2514 \u2591 Keep"], ["\u251c \u2591 Delete", "\u2514 \u2588 Keep"]],
  ["the row's end", ["Delete \u2588", "Keep \u2591"], ["Delete \u2591", "Keep \u2588"]],
  ["two glyphs", ["\u2588\u2588 Delete", "\u2591\u2591 Keep"], ["\u2591\u2591 Delete", "\u2588\u2588 Keep"]],
  ["a column rule", ["\u2588 \u2502 Delete", "\u2591 \u2502 Keep"], ["\u2591 \u2502 Delete", "\u2588 \u2502 Keep"]],
];
test.each(SWAPPED_MARKS.flatMap(([shape, before, after]) => ["copilot", "claude"].map((agent) => [agent, shape, before, after] as const)))(
  "still refuses %s's answer once a selection marked beside %s moved", async (agent, _shape, before, after) => {
    const menu = (rows: readonly [string, string]) => `Remove the staging database?\n\n${rows[0]}\n${rows[1]}\n\n\u2191/\u2193 to move \u00b7 enter to choose\n`;
    await withPane(agent, "blocked", menu(before), async (pane) => {
      const prompt = (await card())!;
      pane.screen = menu(after);
      expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Enter") })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
    });
  });

// The read right before the key, not only the answer's first read, must still show the card: the screen changes after
// the answer has read it, between that read and the key (merge-pass review of #3730)
test("refuses the key when the question changed after the answer's first read", async () => {
  const screen = recorded("copilot-1.0.109-ask-32s");
  await withPane("copilot", "blocked", screen, async (pane) => {
    const prompt = (await card())!;
    let reads = 0;
    pane.onRead = () => { if (++reads === 2) pane.screen = screen.replace("Which color?", "Which size?"); };
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Enter") })).toEqual({ status: 409, code: "prompt_changed" });
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(pane.sent).toEqual([]);
  });
});

test("sends nothing for an answer given up during the read before its key", async () => {
  const screen = recorded("copilot-1.0.109-ask-32s");
  await withPane("copilot", "blocked", screen, async (pane) => {
    const prompt = (await card())!;
    const given = new AbortController();
    let reads = 0;
    pane.onRead = () => { if (++reads === 2) given.abort(); };
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Enter") }, given.signal)).toEqual({ status: 409, code: "prompt_changed" });
    expect(pane.sent).toEqual([]);
  });
});

test.each([
  ["hermes", "\u2753 Which color?", "\u2753 Which size?"],
  ["muse", "Request user input Color", "Request user input Size"],
  ["maki", "bash> List directory contents", "bash> Remove directory contents"],
  ["kimi", "Using Shell (ls -la)", "Using Shell (rm -rf .)"],
  ["dsh-tui", "Checking with you", "Deleting for you"],
])("keeps %s's card while its timer or spinner redraws, and not once its words change", (agent, from, to) => {
  const [before, after] = ["a", "b"].map((frame) => recorded(`lab-${agent}-waiting-${frame}`)) as [string, string];
  expect(after).not.toBe(before);
  expect(parseFallbackPrompt(agent, after).id).toBe(parseFallbackPrompt(agent, before).id);
  // Muse turns its glyph through three frames
  if (agent === "muse") expect(parseFallbackPrompt(agent, after.replace("\u25c7 Request", "\u25c6 Request")).id).toBe(parseFallbackPrompt(agent, before).id);
  expect(after.split(from).length).toBe(2);
  expect(parseFallbackPrompt(agent, after.replace(from, to)).id).not.toBe(parseFallbackPrompt(agent, before).id);
});

// OpenCode 2.4.5 turns the spinner of the tool call its permission dialog asks about above the dialog (#5423)
test("keeps OpenCode's fallback card while its tool call's spinner turns, and not once the call changes", () => {
  const [before, after] = ["a", "b"].map((frame) => recorded(`opencode-permission-2.4.5-${frame}`)) as [string, string];
  expect(after).not.toBe(before);
  expect(parseFallbackPrompt("opencode", after).id).toBe(parseFallbackPrompt("opencode", before).id);
  expect(parseFallbackPrompt("opencode", after.replace("⠦ echo matrix", "⠦ rm -rf")).id).not.toBe(parseFallbackPrompt("opencode", before).id);
});

test("answers OpenCode's fallback card with Esc after its spinner turned (#5423)", async () => {
  await withPane("opencode", "blocked", recorded("opencode-permission-2.4.5-a"), async (pane) => {
    const prompt = (await card())!;
    expect(labels(prompt)).toContain("Esc");
    pane.screen = recorded("opencode-permission-2.4.5-b");
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Esc") })).toEqual({ status: 200, code: undefined });
    expect(pane.sent).toEqual(["esc"]);
  });
});

// two tool calls at once draw two tool rows, each with its own spinner frame
test.each([
  ["maki", "\u280f bash> List directory contents", "\u280b read> Read notes.txt"],
  ["kimi", "\u280b Using Shell (ls -la)", "\u2819 Using ReadFile (notes.txt)"],
])("keeps %s's card while the spinners of two tool rows turn", (agent, row, second) => {
  const screen = recorded(`lab-${agent}-waiting-a`);
  const line = screen.split("\n").find((each) => each.trimStart().startsWith(row))!;
  const twice = screen.replace(line, `${line}\n${line.replace(row, second)}`);
  const turned = twice.replace(row, `\u2839${row.slice(1)}`).replace(second, `\u283c${second.slice(1)}`);
  expect(turned).not.toBe(twice);
  expect(parseFallbackPrompt(agent, turned).id).toBe(parseFallbackPrompt(agent, twice).id);
});

// a wider pane pads maki's status bar after its mode: " ⠙ [BUILD]      /home/…/maki  anthropic/…"
test("keeps maki's card while its spinner turns on a status bar padded after its mode", () => {
  const screen = recorded("lab-maki-waiting-a").replace("[BUILD]../scratch", "[BUILD]        /home/me/scratch");
  expect(screen).toContain("\u2807 [BUILD]        /home");
  expect(parseFallbackPrompt("maki", screen.replace("\u2807 [BUILD]", "\u2819 [BUILD]")).id).toBe(parseFallbackPrompt("maki", screen).id);
});

// Grok 1.0.92 redraws the tool call its permission panel asks about every tenth of a second (apps/host/fixtures/record-cards)
test.each(["long-a1", "phone-a1"])("keeps Grok's permission card (%s) while its tool call's timers tick, and not once its words change", (name) => {
  const turns = (JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/record-cards/grok.json"), "utf8")) as { turns: { turn: string; screen: string }[] }).turns;
  const screen = turns.find((turn) => turn.turn === name)!.screen;
  const row = screen.split("\n").find((line) => line.includes("[↓][stop]"))!;
  const ticked = row.replace(/(\d+)s ⇣([\d.]+)k/u, (_all, seconds: string, tokens: string) => `${Number(seconds) + 3}s ⇣${(Number(tokens) + 0.4).toFixed(1)}k`).replace("0.0s", "0.3s");
  expect(ticked).not.toBe(row);
  expect(parseFallbackPrompt("grok", screen.replace(row, ticked)).id).toBe(parseFallbackPrompt("grok", screen).id);
  expect(parseFallbackPrompt("grok", screen.replace(row, row.replace("◆ Run", "◆ Remove"))).id).not.toBe(parseFallbackPrompt("grok", screen).id);
});

// The refusal on each recorded approval (short-d) sends the one key that refuses in that CLI, measured on the real
// TUIs: Copilot 1.0.109 only moves its cursor to a typed 3 and Letta 0.34.23 ignores it, where Esc refuses; Esc in
// Grok 1.0.92 moves its focus to the scrollback, where the panel's own number for "No, reject" refuses (#4570, #4571)
const recordedTurn = (agent: string, name: string): string => (JSON.parse(readFileSync(join(import.meta.dir, `../fixtures/record-cards/${agent}.json`), "utf8")) as { turns: { turn: string; screen: string }[] }).turns
  .find((recorded) => recorded.turn === name)!.screen;

test.each([
  ["copilot", "short-d", "No, and tell Copilot what to do differently (Esc to stop)", ["esc"]],
  ["letta", "short-d", "No, and tell Letta Code what to do differently", ["esc"]],
  ["grok", "short-d", "No, reject", ["text:4"]],
  // a phone-wide pane cuts the row's hint, and Grok numbers this panel's rows from 2
  ["grok", "phone-a1", "No, reject", ["text:3"]],
])("refuses %s's recorded approval (%s) from its card with the key that refuses", async (agent, name, refusal, keys) => {
  await withPane(agent, "blocked", recordedTurn(agent, name), async (pane) => {
    const prompt = (await card())!;
    expect(labels(prompt)).toContain(refusal);
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf(refusal) })).toEqual({ status: 200, code: undefined });
    expect(pane.sent).toEqual(keys);
  });
});

// Letta 0.34.23 cuts a longer command's preview and says so: no card asks to run a command no one sees whole
test.each(["long-a1", "multi-a1", "phone-a1"])("leaves Letta's recorded approval of a command it cut (%s) to the terminal", async (name) => {
  await withPane("letta", "blocked", recordedTurn("letta", name), async () => { expect(await card()).toBeNull(); });
});

const LETTA_REFUSAL = "No, and tell Letta Code what to do differently";

// the numbers and words of an approval's options change: no "don't ask again" row for some commands, and a reason
// typed on the last row stands in place of its words
test.each([
  ["two options", (screen: string) => screen.replace(/\n {2}2\. Yes, and don't ask again[^\n]*/u, "").replace(`  3. ${LETTA_REFUSAL}`, `  2. ${LETTA_REFUSAL}`)],
  ["a typed reason", (screen: string) => screen.replace("❯ 1. Yes", "  1. Yes").replace(`  3. ${LETTA_REFUSAL}`, "❯ 3. list one folder only█").replace("Enter to select · Esc to cancel", "Enter to submit · Esc to clear")],
  ["colours", (screen: string) => screen.replace("Run this command?", "\u001b[0m\u001b[1m\u001b[38;2;140;140;249mRun this command?\u001b[0m").replace("… output clipped", "\u001b[0m\u001b[2m… output clipped\u001b[0m")
    .replace(`  3. ${LETTA_REFUSAL}`, `\u001b[0m  3.\u001b[0m \u001b[2m${LETTA_REFUSAL}\u001b[0m`)],
  ["its preview kept in the transcript", (screen: string) => screen.replace("\n\n❯ 1. Yes", "\n\n\n❯ 1. Yes")],
  ["the heading repeated in the agent's own description", (screen: string) => screen.replace("  HLD approval letta-long-a1", "  Run this command?")],
])("leaves an open Letta approval of a command it cut to the terminal, drawn with %s", async (_drawn, redraw) => {
  const recorded = recordedTurn("letta", "long-a1");
  const screen = redraw(recorded);
  expect(screen).not.toBe(recorded);
  expect(registry.waits("letta", screen)).toBe(true);
  await withPane("letta", "blocked", screen, async () => { expect(await card()).toBeNull(); });
});

// the agent's own description can draw what looks like a later prompt: a rule a narrowed pane wraps onto the first
// column, or one a carriage return puts there
const wrapAt = (screen: string, cols: number): string => screen.split("\n").flatMap((line) => line.match(new RegExp(`.{1,${cols}}`, "gu")) ?? [""]).join("\n");
const lettaDescribed = (name: string, description: string): string => recordedTurn("letta", name).replace(`  HLD approval letta-${name}`, () => description);
const rule = (cols: number): string => "─".repeat(cols);
test.each([
  ["a wrapped rule on a phone", lettaDescribed("phone-a1", `  ${rule(45)}\n${rule(15)}\n  Check`).replace(/(Esc to cancel)[^]*$/u, "$1\n")],
  ["a rule wrapped by a narrowed pane", wrapAt(lettaDescribed("long-a1", `  ${rule(60)}\n  Check status`), 47)],
  ["a rule wrapped by a narrowed pane, over a cut of lines", wrapAt(lettaDescribed("multi-a1", `  ${rule(60)}\n  Check status`), 47)],
  ["a rule at the first column", lettaDescribed("long-a1", `${rule(10)}\n  HLD approval letta-long-a1`)],
  ["a rule at the first column over an input row", lettaDescribed("long-a1", `${rule(10)}\n> note`)],
  ["a whole input box", lettaDescribed("long-a1", `${rule(120)}\n› done\n${rule(120)}`)],
  ["a second approval's heading", lettaDescribed("long-a1", `${rule(120)}\nRun this command?\n\n  $ ls`)],
])("leaves an open Letta approval of a command it cut to the terminal when its description draws %s", async (_drawn, screen) => {
  expect(screen).toMatch(/^ {2}… (?:output clipped|\+3 more lines)$/mu);
  expect(registry.waits("letta", screen)).toBe(true);
  await withPane("letta", "blocked", screen, async () => { expect(await card()).toBeNull(); });
});

test("leaves a later Letta approval to the terminal too while an old cut one is in view", async () => {
  const screen = `${recordedTurn("letta", "long-a1")}\n${recordedTurn("letta", "short-d")}`;
  await withPane("letta", "blocked", screen, async () => { expect(await card()).toBeNull(); });
});

// Grok's refusal is read off the permission panel that ends the screen only: a Grok question drawn like one (its own
// footer says "Tab:next answer"), or a row like the refusal above the panel, gets no key that the panel would take
// for another row
test("offers no refusal row on a Grok question drawn like a permission panel", () => {
  const screen = recorded("grok-1.0.77-ask");
  const alike = screen.replace("┃  Option A or option B?", "┃  ›  Run setup?")
    .replace(/1 \(○\) Option A[^\n]*/u, "1 (●) Yes, proceed").replace(/2 \(○\) Option B[^\n]*/u, "2 (○) No, reject (type to add feedback)");
  expect(alike).toContain("No, reject");
  expect(labels(parseFallbackPrompt("grok", alike))).toEqual(["Enter", "Esc"]);
});

test("takes Grok's refusal from the panel itself, not from a row like it above the panel", async () => {
  const screen = recordedTurn("grok", "phone-a1");
  const above = screen.replace("  ┃\n  ┃  ›", "  ┃  2 (○) No, reject (type to add feedback)\n\n  ┃\n  ┃  ›");
  expect(above).not.toBe(screen);
  await withPane("grok", "blocked", above, async (pane) => {
    const prompt = (await card())!;
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("No, reject") })).toEqual({ status: 200, code: undefined });
    expect(pane.sent).toEqual(["text:3"]);
  });
});

// Muse 1.4.25 keeps "◇ Calling tools (21s · esc to interrupt)" over its approval dialog, its time and glyph ticking
test("keeps Muse's approval card while the row over it ticks, and not once its words change", () => {
  const turn = (JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/record-cards/muse.json"), "utf8")) as { turns: { turn: string; screen: string }[] }).turns
    .find((recorded) => recorded.turn === "long-a1")!;
  const row = turn.screen.split("\n").find((line) => line.includes("· esc to interrupt)"))!;
  const ticked = row.replace(/\((\d+)s · /u, (_all, seconds: string) => `(${Number(seconds) + 7}s · `).replace(/[◆◈◇]/u, "◇");
  expect(ticked).not.toBe(row);
  expect(parseFallbackPrompt("muse", turn.screen.replace(row, ticked)).id).toBe(parseFallbackPrompt("muse", turn.screen).id);
  expect(parseFallbackPrompt("muse", turn.screen.replace(row, row.replace("Calling tools", "Deleting files"))).id).not.toBe(parseFallbackPrompt("muse", turn.screen).id);
});

test("keeps Hermes's card in its first ten seconds, where the timer is padded with two spaces", () => {
  const screen = recorded("lab-hermes-waiting-a");
  expect(screen.split("( 57.9s").length).toBe(2);
  const at = (time: string) => parseFallbackPrompt("hermes", screen.replace("( 57.9s", time)).id;
  expect(at("(  5.3s")).toBe(at("(  5.2s"));
  expect(at("(  5.2s")).toBe(at("( 57.9s"));
  // a token count past a thousand is drawn with a K
  expect(screen.split("\u2193 34 tok)").length).toBe(2);
  expect(parseFallbackPrompt("hermes", screen.replace("\u2193 34 tok)", "\u2193 1.2K tok)")).id).toBe(at("( 57.9s"));
});

test("keeps the words Hermes's status bar echoes, blanking only its ticking segments", () => {
  const [before, after] = ["a", "b"].map((frame) => recorded(`lab-hermes-waiting-${frame}`)) as [string, string];
  const echo = "\u2500 Use your tool for asking...";
  expect(after.split(echo).length).toBe(2);
  expect(parseFallbackPrompt("hermes", after).id).toBe(parseFallbackPrompt("hermes", before).id);
  expect(parseFallbackPrompt("hermes", after.replace(echo, "\u2500 Delete the staging data...")).id).not.toBe(parseFallbackPrompt("hermes", before).id);
  expect(after.split("\u2624 gpt-6-luna \u2502").length).toBe(2);
  expect(parseFallbackPrompt("hermes", after.replace("\u2624 gpt-6-luna \u2502", "\u2624 gpt-6-sol \u2502")).id).not.toBe(parseFallbackPrompt("hermes", before).id);
});

// A picker of the agent's own that herdr reports at rest under (Devin's and Copilot's folder trust at start): the chat
// shows its card, and a chat message is refused rather than picking the row under the cursor (core/composer.ts).
test.each([
  ["devin-3000.12.43-trust", true],
  ["copilot-1.0.109-trust-logo-a", true],
  ["agy-1.5.6-trust", true],
  ["devin-3000.12.43-composer", false],
  ["copilot-1.0.109-composer", false],
  ["grok-1.0.77-composer", false],
])("tells an agent's own picker from its composer (%s)", (name, picker) => {
  expect(agentPickerOwnsScreen(recorded(name))).toBe(picker);
});

// a narrow pane wraps the key hint onto a second row: neither row alone both moves and chooses
test.each(["↑↓ sel", "↑↓ select ·", "↑↓ select · "])("tells Devin's folder trust with its key hint wrapped after %p", (head) => {
  const lines = recorded("devin-3000.12.43-trust").split("\n");
  const at = lines.findIndex((line) => line.includes("↑↓ select"));
  const hint = lines[at]!;
  const cut = hint.indexOf(head) + head.length;
  lines.splice(at, 1, hint.slice(0, cut), hint.slice(cut));
  expect(agentPickerOwnsScreen(lines.join("\n"))).toBe(true);
});

test("tells a picker whose worded key hint wraps inside a word", () => {
  const screen = recorded("devin-3000.12.43-trust").replace(/ ↑↓ select .*/, " up/down to move · en\nter to select");
  expect(agentPickerOwnsScreen(screen)).toBe(true);
});

// Antigravity's and Devin's folder trust at start: a card of its two answers in the user's words, over the folder, the
// row under the agent's cursor highlighted; herdr reports Devin at rest meanwhile
test.each([
  ["agy", "blocked", "agy-1.5.20-trust", "/home/user/projects/new-app"],
  ["agy", "blocked", "agy-1.5.6-trust", "/home/user/scratch/agy"],
  ["devin", "idle", "devin-3000.12.43-trust", "~/scratch/devin"],
])("offers %s's folder trust as a trust card and trusts with Enter (%s, %s)", async (agent, status, name, folder) => {
  await withPane(agent, status, recorded(name), async (pane) => {
    const prompt = (await card())!;
    expect(prompt.fallback).not.toBe(true);
    expect(prompt.own_text?.question).toEqual({ key: "Trust this folder?" });
    expect(Object.values(prompt.own_text?.labels ?? {})).toEqual([{ key: "Trust this folder" }, { key: "Cancel (exit)" }]);
    expect(prompt.default_option_index).toBe(0);
    expect(prompt.body?.split("\n")[0]).toBe(folder);
    expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
    expect(pane.sent).toEqual(["enter"]);
    // still drawn a moment after its Enter: not asked again, so no second Enter goes after it
    expect(await card()).toBeNull();
    expect((await answer(prompt.id, { option_index: 0 })).status).toBe(409);
    expect(pane.sent).toEqual(["enter"]);
    // redrawn by the agent, then the same trust again (another start in the folder) is asked again
    pane.screen = "";
    expect((await card())?.own_text?.question).not.toEqual({ key: "Trust this folder?" });
    pane.screen = recorded(name);
    expect((await card())?.own_text?.question).toEqual({ key: "Trust this folder?" });
  });
});

// a narrow pane wraps the question, the hint (inside a word too) and the folder, whose rows stay as drawn
test.each([
  ["agy", "blocked", recorded("agy-1.5.20-trust").replace("contents of this project?", "contents of this\nproject?")
    .replace("enter Confirm", "enter Con\n  firm").replace("/home/user/projects/new-app", "/home/user/My \nProject"), "/home/user/My\nProject"],
  ["devin", "idle", recorded("devin-3000.12.43-trust").replace("authors of this directory?", "authors of\n   this directory?")
    .replace("↵ confirm ·", "↵ con\n firm ·").replace("\n ~/scratch/devin\n", "\n ~/My \n Project\n"), "~/My\nProject"],
])("reads %s's folder trust wrapped on a narrow pane", async (agent, status, screen, folder) => {
  await withPane(agent, status, screen, async () => {
    const prompt = (await card())!;
    expect(prompt.own_text?.question).toEqual({ key: "Trust this folder?" });
    expect(prompt.body?.startsWith(`${folder}\n`)).toBe(true);
  });
});

// an interactive login shell (`bash -il`) back in front under agy's or Devin's trust takes no key
test.each([
  ["agy", "agy-1.5.20-trust"],
  ["devin", "devin-3000.12.43-trust"],
])("offers no %s trust card while a shell holds the pane", async (agent, name) => {
  await withPane(agent, "blocked", recorded(name), async (pane) => {
    const live = (await card())!;
    pane.front = ["bash", "-il"];
    expect(await card()).toBeNull();
    expect((await answer(live.id, { option_index: 0 })).status).toBe(409);
    expect(pane.sent).toEqual([]);
  });
});

// Devin gone to the shell under its trust: neither the trust card nor raw keys for the shell
test("offers no card for Devin's trust left above the shell it exited to", async () => {
  await withPane("devin", "idle", `${recorded("devin-3000.12.43-trust").trimEnd()}\nuser@host:~/scratch/devin$ \n`, async (pane) => {
    pane.front = ["bash"];
    expect(await card()).toBeNull();
  });
});

// agy's first start draws its color scheme over the trust's own hint, and a trust frame whose hint names another key is
// not the one read: both stay with the fallback card
test.each([
  ["the first-start color scheme", recorded("agy-1.5.20-color-scheme")],
  ["a trust frame whose Enter toggles", recorded("agy-1.5.20-trust").replace("enter Confirm", "space Toggle")],
])("offers no trust card for agy's %s", async (_, screen) => {
  await withPane("agy", "blocked", screen, async () => {
    expect((await card())!.fallback).toBe(true);
  });
});

test.each([
  ["devin", "idle", recorded("devin-3000.12.43-composer")],
  ["claude", "idle", recorded("devin-3000.12.43-trust")],
])("offers no card for %s at rest without a picker of its own", async (agent, status, screen) => {
  await withPane(agent, status, screen, async () => {
    expect(await card()).toBeNull();
  });
});

// Copilot 1.0.109 draws its numbered menus in a box (`│ ❯ 1. Yes │`): read through the box, each row is an option
// answered by its number, as Copilot takes it (answered live: "1" ran the command)
test.each([
  ["copilot-1.0.109-run-command", "Do you want to run this command?", ["Yes", "No, and tell Copilot what to do differently (Esc to stop)"]],
  ["copilot-1.0.109-trust-logo-a", "Do you trust the files in this folder?", ["Yes", "Yes, and remember this folder for future sessions", "No (Esc)"]],
])("offers each row of Copilot's boxed menu (%s)", async (name, question, rows) => {
  await withPane("copilot", "blocked", recorded(name), async (pane) => {
    const prompt = (await card())!;
    expect(prompt.question).toBe(question);
    expect(labels(prompt)).toEqual([...rows, "Enter", "Esc"]);
    expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
    expect(pane.sent).toEqual(["text:1"]);
    // the row's number Copilot took is no draft of the person's: herdr-core would hold the next chat send for it (#5518)
    expect(pane.automatic).toEqual([true]);
  });
});
