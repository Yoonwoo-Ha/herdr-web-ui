import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import { copilotAfterPaste, nativeQueueInput, queueBoxEmpty, queueBoxHolds, queuePane } from "./native-queue.ts";
import type { PendingContextRead } from "./pending-dispatch.ts";

// The live rows of Pi 1.4.0, omp 18.14.0 and OpenCode 2.2.2 during a turn at 60 columns, half a second after the paste
// of each text below (recorded from the real programs on herdr-core 0.1.23, 2026-12-22).
const words = (count: number) => Array.from({ length: count }, (_, i) => i % 7 === 3 ? "한글 단어" : i % 5 === 2 ? "double  space" : `word${i}`).join(" ");
const TEXTS: Record<string, string> = {
  short: "hello queue",
  wrapped: words(30),
  "five lines": "first\n  indented\n\n- item one\n- item two",
  "twenty lines": Array.from({ length: 20 }, (_, i) => `row number ${i + 1}`).join("\n"),
  "one long line": words(150),
  "nine wide lines": Array.from({ length: 9 }, (_, i) => `${i}: ${words(9)}`).join("\n"),
};
const recorded = readFileSync(join(import.meta.dir, "../fixtures/queue-boxes-60.txt"), "utf8").split(/^## /m).slice(1).map((section) => {
  const head = section.slice(0, section.indexOf("\n"));
  const [, agent, label] = /^(\S+) \S+: (.+)$/.exec(head)!;
  return { head, agent: agent!, sent: TEXTS[label!]!, screen: section.slice(head.length + 1).trimEnd() };
});
const rule = "─".repeat(60);
const copilot = (box: string) => [rule, `❯ ${box}`, rule, " ○ Working ctrl+c interrupt · ctrl+enter enqueue     gpt-4o"].join("\n");
const cases = [...recorded,
  { head: "copilot 1.0.127: short", agent: "copilot", sent: "hello queue", screen: copilot("hello queue") },
  { head: "copilot 1.0.127: wrapped", agent: "copilot", sent: "one two three", screen: copilot("one two\n  three") },
];
/** The box's last row that has text, and where that text ends. */
const typedInto = (screen: string, sent: string, typed: string): string => {
  const rows = screen.split("\n"), end = sent.trimEnd().slice(-1);
  const at = rows.findLastIndex((row) => row.endsWith(end) && !/Anthropic$/.test(row) || /(?:lines|chars)\]$|^╰─ 📄 #1$/.test(row));
  rows[at] += typed;
  return rows.join("\n");
};

describe("the box of an agent that queues with a key of its own", () => {
  it.each(cases.map((entry) => [entry.head, entry] as const))("is read as our paste (%s)", (_, { agent, sent, screen }) => {
    expect(queueBoxHolds(agent, screen, sent)).toBe(true);
    expect(queueBoxEmpty(agent, screen)).toBe(false);
  });

  it.each(cases.map((entry) => [entry.head, entry] as const))("is another once a letter is typed after it (%s)", (_, { agent, sent, screen }) => {
    const changed = typedInto(screen, sent, "x");
    expect(changed).not.toBe(screen);
    expect(queueBoxHolds(agent, changed, sent)).toBe(false);
  });

  it.each(cases.filter(({ head }) => head.endsWith(": short")).map((entry) => [entry.head, entry] as const))(
    "is not our paste when it is empty, holds only a part, or is covered (%s)", (_, { agent, sent, screen }) => {
      const empty = screen.replace("hello queue", "").replace(/[ \t]+$/gm, "");
      expect(queueBoxEmpty(agent, empty)).toBe(true);
      expect(queueBoxHolds(agent, empty, sent)).toBe(false);
      expect(queueBoxHolds(agent, screen.replace("hello queue", "queue"), sent)).toBe(false);
      const card = `${screen}\n\n Allow this command?\n › Yes\n   No\n\n enter to confirm`;
      expect(queueBoxHolds(agent, card, sent)).toBe(false);
      expect(queueBoxEmpty(agent, card)).toBe(false);
    });

  // a paste too long to show: the box has only its sign, and in it the agent's own count of the text
  const long = TEXTS["twenty lines"]!, wide = TEXTS["one long line"]!;
  const boxes: Record<string, (box: string) => string> = {
    pi: (box) => `── ⠙ Working ${rule}\n${box}\n${rule}\n/tmp\n1.0% / 128k`,
    omp: (box) => ` ⠙ 0s > model > /tmp ▶────\n╰─ ${box}`,
    opencode: (box) => recorded.find((entry) => entry.agent === "opencode" && entry.sent === long)!.screen.replace("[Pasted ~20 lines]", box),
    copilot,
  };
  it.each([
    ["pi", long, "[paste #1 +20 lines]", ["[paste #1 +21 lines]", "[paste #1 +2 lines]", "[paste #1 270 chars]", "[paste #1]"]],
    // blanks count here: as #1 with 1237 characters, #11 with 237 would be the same letters
    ["pi", wide, "[paste #12 1237 chars]", ["[paste #1 1238 chars]", "[paste #1 11237 chars]", "[paste #11 237 chars]"]],
    ["omp", long, "[Paste #1, +20 lines]", ["[Paste #1, +21 lines]", "[Paste #1, 270 chars]"]],
    ["omp", wide, "[Paste #1, 1237 chars]", ["[Paste #1, 1238 chars]", "[Paste #1, 11237 chars]"]],
    ["opencode", long, "[Pasted ~20 lines]", ["[Pasted ~21 lines]", "[Pasted ~2 lines]"]],
    ["opencode", wide, "[Pasted ~1 lines]", ["[Pasted ~11 lines]"]],
    ["copilot", long, "[Paste #3 - 20 lines]", ["[Paste #3 - 21 lines]", "[Paste #3 - 120 lines]", "[Paste #3]"]],
  ] as const)("holds our paste only while the count in its sign is ours (%s, %#)", (agent, sent, ours, others) => {
    expect(queueBoxHolds(agent, boxes[agent]!(ours), sent)).toBe(true);
    for (const other of others) expect([other, queueBoxHolds(agent, boxes[agent]!(other), sent)]).toEqual([other, false]);
    expect(queueBoxHolds(agent, boxes[agent]!(`${ours} ${ours}`), sent)).toBe(false);
    expect(queueBoxHolds(agent, boxes[agent]!(`${ours}x`), sent)).toBe(false);
  });

  const rows = (count: number, row: string) => Array.from({ length: count }, () => row).join("\n");
  // each sign as the real program drew it for that text
  it.each([
    ["a last newline", `${rows(12, "row")}\n`, "[paste #1 +13 lines]", "[Pasted ~12 lines]", "[Paste #1 - 12 lines]"],
    ["blank rows around it", `\n\n  ${rows(12, "row")}\n\n`, "[paste #1 +16 lines]", "[Pasted ~12 lines]", "[Paste #1 - 15 lines]"],
    ["Windows line ends", rows(14, "row").replaceAll("\n", "\r\n"), "[paste #1 +14 lines]", "[Pasted ~14 lines]", "[Paste #1 - 14 lines]"],
    ["line ends of Unicode", rows(11, "row\u2028part\u0085part"), "[paste #1 +11 lines]", "[Pasted ~11 lines]", "[Paste #1 - 33 lines]"],
    ["tabs, emoji and Hangul in parts", `${"a\tb 👩‍💻 \u1112\u1161\u11ab\u1100\u1173\u11af ".repeat(80)}end`, "[paste #1 1603 chars]", "[Pasted ~1 lines]", null],
    ["tabs, over 20 KB", rows(300, `\t${"t".repeat(90)}`), "[paste #1 +300 lines]", "[Pasted ~300 lines]", "[Saved pasted content to workspace (27.8 KB) id=1]"],
    ["Hangul, over 20 KB", rows(120, "가".repeat(100)), "[paste #1 +120 lines]", "[Pasted ~120 lines]", "[Saved pasted content to workspace (35.3 KB) id=5]"],
    ["a last newline that rounds the size up", `${"x".repeat(25651)}\n`, "[paste #1 25652 chars]", "[Pasted ~1 lines]", "[Saved pasted content to workspace (25.1 KB) id=1]"],
  ] as const)("counts a paste as its agent does (%s)", (_, sent, pi, opencode, copilotSign) => {
    for (const [agent, sign] of [["pi", pi], ["opencode", opencode], ["copilot", copilotSign]] as const) {
      if (sign === null) continue;
      expect([agent, queueBoxHolds(agent, boxes[agent]!(sign), sent)]).toEqual([agent, true]);
      expect([agent, queueBoxHolds(agent, boxes[agent]!(sign), `${sent}\n${sent}`)]).toEqual([agent, false]);
    }
  });

  it("takes omp's sign without a count for ours, and never two of them", () => {
    expect(queueBoxHolds("omp", boxes["omp"]!("📄 #1"), long)).toBe(true);
    expect(queueBoxHolds("omp", boxes["omp"]!("📄 #1 📄 #2"), long)).toBe(false);
    expect(queueBoxHolds("pi", boxes["pi"]!("📄 #1"), long)).toBe(false);
  });

  it("takes a rule in our own text for text, not for the edge of the box", () => {
    const sent = `above\n${rule}\nbelow`;
    expect(queueBoxHolds("pi", `── ⠙ Working ${rule}\n${sent}\n${rule}\n/tmp\n1.0% / 128k`, sent)).toBe(true);
    expect(queueBoxHolds("copilot", copilot(`above\n  ${rule}\n  below`), sent)).toBe(true);
  });

  it("does not take the end of a short message for the whole of it", () => {
    expect(queueBoxHolds("omp", "  ⎋ Working…\n ⠙ 0s > model > /tmp ▶────\n╰─ two\n   three", "one\ntwo\nthree")).toBe(false);
  });

  it("reads no box in a style it does not know, nor of another agent", () => {
    expect(queueBoxEmpty("omp", " π > model > /tmp ▶────\n❯ ")).toBe(false);
    expect(queueBoxEmpty("gemini", " >   Type your message or @path/to/file")).toBe(false);
  });
});

// Copilot 1.0.109 draws its box in one of two frames, by what it knows of the terminal; a signed-out Copilot on a
// stand-in for the model, at three widths
const copilotScreens = readFileSync(join(import.meta.dir, "../fixtures/copilot-1.0.109-boxes.txt"), "utf8").split(/^## /m).slice(1).map((section) => {
  const head = section.slice(0, section.indexOf("\n"));
  return { head, frame: head.split(" ")[0]!, state: head.slice(head.indexOf(": ") + 2), screen: section.slice(head.length + 1).trimEnd() };
});
/** What is read of each state: before a paste, after one, and whether a turn runs whatever herdr says. */
const COPILOT_READS: Record<string, [ReturnType<typeof nativeQueueInput>, ReturnType<typeof copilotAfterPaste>, boolean]> = {
  "at rest": ["ready", "idle", false], "plan at rest": ["ready", "idle", false], "a draft at rest": ["draft", "idle", false],
  "in the turn": ["ready", "waiting", true], "plan, in the turn": ["ready", "waiting", true], "queued in the turn": ["ready", "waiting", true], "a slow model": ["ready", "waiting", true],
  "our paste in the turn": ["draft", "working", true], "plan, our paste in the turn": ["draft", "working", true], "a wrapped paste in the turn": ["draft", "working", true],
  // what stands in that box runs as a command
  "shell at rest": ["draft", null, false], "shell, a command at rest": ["draft", null, false], "shell, in the turn": ["draft", null, true], "shell, a command in the turn": ["draft", null, true],
};

describe("Copilot's box, in both of its frames", () => {
  const read = (screen: string) => nativeQueueInput("copilot", { screen, pane: {}, identity: {} } as unknown as PendingContextRead);
  const works = (screen: string) => queuePane({ agent_status: "idle" } as Parameters<typeof queuePane>[0], "copilot", screen).agent_status === "working";

  it.each(copilotScreens.map((entry) => [entry.head, entry] as const))("is read with its footer (%s)", (_, { frame, head, state, screen }) => {
    // too narrow for the mode in the footer: the box itself tells of the shell, by its hint or its `!`
    const narrow = state === "shell, in the turn" && !head.includes(" 100");
    const expected = narrow ? [frame === "rail" ? "draft" : "unknown", null, true] : COPILOT_READS[state]!;
    expect([read(screen), copilotAfterPaste(screen), works(screen)]).toEqual(expected as never);
  });

  it.each(copilotScreens.filter(({ state }) => /our paste|wrapped/.test(state)).map((entry) => [entry.head, entry] as const))("holds our paste and nothing else (%s)", (_, { screen, state }) => {
    const sent = state.includes("wrapped") ? Array.from({ length: screen.includes("word59") ? 60 : 30 }, (__, i) => `word${i}`).join(" ") : "follow up";
    expect(queueBoxHolds("copilot", screen, sent)).toBe(true);
    expect(queueBoxHolds("copilot", typedInto(screen, sent, "x"), sent)).toBe(false);
    expect(queueBoxEmpty("copilot", screen)).toBe(false);
  });

  it.each(copilotScreens.filter(({ state }) => state === "in the turn").map((entry) => [entry.head, entry] as const))("is empty in a turn, unless something covers it (%s)", (_, { screen }) => {
    expect(queueBoxEmpty("copilot", screen)).toBe(true);
    const card = `${screen}\n\n Do you want to run this command?\n ❯ 1. Yes\n   2. No\n\n ↑/↓ to navigate · enter to select`;
    expect([read(card), copilotAfterPaste(card), queueBoxEmpty("copilot", card)]).toEqual(["unknown", null, false]);
  });

  it.each(["", "Plan · Manual Approval · "])("is left alone while a turn is being cancelled, when no key ends it any more (%p)", (mode) => {
    const rail = copilotScreens.find(({ head }) => head === "rail 60: in the turn")!.screen;
    const cancelling = rail.replace(/[^\n]+$/u, ` ${mode}◎ Cancelling`);
    expect([read(cancelling), copilotAfterPaste(cancelling)]).toEqual(["unknown", null]);
  });

  it("is not taken for the frame of a search field or a form, nor for one whose top is out of sight", () => {
    const rail = copilotScreens.find(({ head }) => head === "rail 60: in the turn")!.screen;
    expect(read(rail.replace(/[^\n]+$/u, " enter continue · esc back"))).toBe("unknown");
    expect(read(rail.replace(/^╻▄+$/mu, "┃ a row"))).toBe("unknown");
  });
});
