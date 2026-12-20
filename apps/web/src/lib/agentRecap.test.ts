import { describe, expect, test } from "bun:test";
import { testTerminal } from "./ghostty/testTerminal.test-support.ts";
import { parseAgentRecap } from "./agentRecap.ts";

const prompt = [
  "",
  "",
  "› Ask Codex to do anything",
  "",
  "  GPT-6.3-Astra high fast · ~/demo · Context 69% used",
  "  ← for agents · ? for shortcuts                      ⚠ 1 warning · f2 to view",
];

function parse(lines: readonly string[], baseY = 0, viewportY = baseY, agent: string | null = "codex") {
  return parseAgentRecap(agent, {
    baseY,
    viewportY,
    length: lines.length,
    getLine: (row) => lines[row] === undefined ? undefined : {
      length: lines[row].length,
      getCell: () => undefined,
      isWrapped: false,
      translateToString: () => lines[row]!,
    },
  }, lines.length - baseY);
}

describe("Codex's live recap", () => {
  test("joins the visible summary and next-step wraps", () => {
    expect(parse([
      "• The changes are ready.",
      "",
      "  ↳ Recap: The report includes",
      "           the latest results.",
      "           Next: Review the revisions",
      "           with the team.",
      ...prompt,
    ])).toEqual({
      summary: "The report includes the latest results.",
      next: "Review the revisions with the team.",
    });
  });

  test("reads a recap beside a typed draft and a custom status", () => {
    expect(parse([
      "  ↳ Recap: The report is ready.",
      "",
      "» Add a chart for December",
      "",
      "  ~/demo",
      " ",
    ])).toEqual({ summary: "The report is ready." });
  });

  test("accepts wrapped status text below the composer", () => {
    expect(parse([
      "  ↳ Recap: The report is ready.",
      ...prompt.slice(0, -1),
      " · Main [default]",
      prompt.at(-1)!,
    ])).toEqual({ summary: "The report is ready." });
  });

  test.each([0, 1])("reads a recap above matching composer rules with %i blank rows before the status", (blankRows) => {
    expect(parse([
      "  ↳ Recap: The report is ready.",
      "",
      "────────",
      prompt[2]!,
      "────────",
      ...Array<string>(blankRows).fill(""),
      ...prompt.slice(4),
    ])).toEqual({ summary: "The report is ready." });
  });

  test("rejects mismatched composer rules", () => {
    expect(parse([
      "  ↳ Recap: The report is ready.",
      "",
      "───────",
      prompt[2]!,
      "────────",
      ...prompt.slice(4),
    ])).toBeNull();
  });

  test.each([
    ["a newer request", ["› Check the figures", "", "  Working (esc to interrupt)"]],
    ["a newer answer", ["› Check the figures", "", "• The figures match."]],
    ["an intervening line", ["  An unrelated footer"]],
    ["a second adjacent recap", ["  ↳ Recap: Repeated recap."]],
    ["ambiguous next steps", ["           Next: One thing.", "           Next: Another thing."]],
  ] as const)("rejects %s between the recap and the composer", (_reason, intervening) => {
    expect(parse(["  ↳ Recap: An old report.", ...intervening, ...prompt])).toBeNull();
  });

  test("ignores composer text that mentions the recap label", () => {
    expect(parse(["", ...prompt.slice(0, 2), "›   ↳ Recap: Draft text", ...prompt.slice(3)])).toBeNull();
  });

  test("rejects pickers and overlays with a prompt-like field", () => {
    expect(parse(["  ↳ Recap: The report is ready.", "", "› 1. Select model", "", "  GPT-6.3-Astra · ~/demo"])).toBeNull();
    expect(parse(["  ↳ Recap: The report is ready.", ...prompt, "  Type to find · full transcript · esc cancel"])).toBeNull();
  });

  test("only looks at the live screen", () => {
    const lines = ["  ↳ Recap: An old report.", ...prompt];
    expect(parse(lines, 1)).toBeNull();
    expect(parse([...lines, ...lines], lines.length, 0)).toBeNull();
  });
});

const rule = "─".repeat(55);

const claudeComposer = [rule, "❯", rule, "  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents"];
const qwenComposer = [rule, "> finish the report", rule, "  ➜ demo · qwen", "  Auto mode (shift + tab to cycle)"];
const museComposer = [rule, "❯", rule, "  gpt-6-luna · ~/demo · Auto-review"];

describe.each([
  { agent: "claude", label: "※ recap: ", continuation: "  ", composer: claudeComposer },
  { agent: "qwen", label: "※\uFE0E recap: ", continuation: "  ", composer: qwenComposer },
  { agent: "muse", label: "◆ Recap: ", continuation: "         ", composer: museComposer },
])("$agent's live recap", ({ agent, label, continuation, composer }) => {
  const recap = label + "The report is ready.";
  const footer = ["", ...composer];

  test("joins its visible recap and leaves the next action in the summary", () => {
    expect(parse([recap, continuation + "Next: Review it.", ...footer], 0, 0, agent))
      .toEqual({ summary: "The report is ready. Next: Review it." });
  });

  test("keeps the recap while a draft wraps", () => {
    expect(parse([recap, "", ...composer.slice(0, 2), "  another line", ...composer.slice(2)], 0, 0, agent))
      .toEqual({ summary: "The report is ready." });
  });

  test("ignores labels with empty text, plain messages, or intervening turns", () => {
    expect(parse([label, ...footer], 0, 0, agent)).toBeNull();
    expect(parse(["• " + recap, ...footer], 0, 0, agent)).toBeNull();
    expect(parse([recap, "", "❯ Check the figures", "", "● All checks passed.", ...footer], 0, 0, agent)).toBeNull();
  });

  test("requires the live composer to follow the recap", () => {
    expect(parse([recap, ...composer], 0, 0, agent)).toBeNull();
    const [, ...rest] = composer;
    expect(parse([recap, "", "─────", ...rest], 0, 0, agent)).toBeNull();
    expect(parse([recap, ...footer, "  Use the arrows · Esc cancel"], 0, 0, agent)).toBeNull();
    expect(parse([recap, ...footer, "  Working · esc to interrupt"], 0, 0, agent)).toBeNull();
    expect(parse([recap, ...footer], 1, 1, agent)).toBeNull();
    expect(parse(["", recap, ...footer], 1, 0, agent)).toBeNull();
  });
});

test("Muse uses a bold diamond for regular replies and a plain one for recaps", async () => {
  const terminal = await testTerminal({ cols: 80, rows: 10 });
  try {
    for (const marker of ["\u001b[1m◆ \u001b[22m", "◆ "]) {
      const frame = [marker + "Recap: Sent the report.", "", ...museComposer].join("\r\n");
      await new Promise<void>((resolve) => terminal.write("\u001b[2J\u001b[H" + frame, resolve));
      expect(parseAgentRecap("muse", terminal.buffer.active, terminal.rows))
        .toEqual(marker === "◆ " ? { summary: "Sent the report." } : null);
    }
  } finally {
    terminal.dispose();
  }
});

describe("Claude's explicit /recap", () => {
  const effort = "                                 ◐ medium · /effort";
  const recap = "  ⎿ \u00A0Added a counter to the payments handler.";

  test.each([{ beforeComposer: [] }, { beforeComposer: [effort] }, { beforeComposer: ["", "", effort] }])("reads the current command result with spacer and effort variations", ({ beforeComposer }) => {
    expect(parse(["❯ /recap", recap, "     Next: Check retries.", ...beforeComposer, ...claudeComposer], 0, 0, "claude"))
      .toEqual({ summary: "Added a counter to the payments handler. Next: Check retries." });
  });

  test("reads the away recap above the effort indicator", () => {
    expect(parse(["※ recap: The report is ready.", "", effort, ...claudeComposer], 0, 0, "claude"))
      .toEqual({ summary: "The report is ready." });
  });

  test("keeps a recap describing a failed task", () => {
    expect(parse(["❯ /recap", "  ⎿  Failed to reproduce the race.", effort, ...claudeComposer], 0, 0, "claude"))
      .toEqual({ summary: "Failed to reproduce the race." });
  });

  test("rejects unrelated command results and /recap errors", () => {
    expect(parse(["❯ /recap", "  ⎿ \u00A0API Error: 400 Error response", effort, ...claudeComposer], 0, 0, "claude")).toBeNull();
    expect(parse(["❯ /status", recap, effort, ...claudeComposer], 0, 0, "claude")).toBeNull();
    expect(parse(["❯ /recap", "  ⎿ \u00A0Nothing to recap yet — send a message first.", effort, ...claudeComposer], 0, 0, "claude")).toBeNull();
    expect(parse(["❯ /recap", "  ⎿ \u00A0Failed to generate a recap.", effort, ...claudeComposer], 0, 0, "claude")).toBeNull();
  });
});

describe("Oh My Pi's live recap", () => {
  const recap = " ※ recap: The report is ready.";
  const composer = ["", " π > model > 📁 ~/demo > ◫ 7.9K/? ⟲ ▶──────────────────────", "╰─ Add a chart"];

  test("reads a padded recap beside a multiline draft", () => {
    expect(parse(["", recap, " Next: Review it.", ...composer, "   for December"], 0, 0, "omp"))
      .toEqual({ summary: "The report is ready. Next: Review it." });
  });

  test("reads a tight recap above the framed composer", () => {
    expect(parse(["", "※ recap: The report is ready.", "", "╭── π > model > ~/demo ─╮", "╰─ Add a chart ─────────╯"], 0, 0, "omp"))
      .toEqual({ summary: "The report is ready." });
  });

  test("rejects old recaps and an open slash menu", () => {
    expect(parse([recap, "", " Add a chart", "", "● Here's the chart.", ...composer], 0, 0, "omp")).toBeNull();
    expect(parse([recap, ...composer.slice(0, -1), "╰─ /mo", "❯ model  Change model"], 0, 0, "omp")).toBeNull();
  });
});

test("ignores otherwise valid recaps in unsupported agents", () => {
  for (const agent of [null, "gemini", "toString"]) {
    expect(parse(["※ recap: The report is ready.", "", ...claudeComposer], 0, 0, agent)).toBeNull();
  }
});

describe("Grok Build's live recap", () => {
  const composer = [
    "", "",
    "  ╭──────────────────────────────────────────╮",
    "  │ ❯                                        │",
    "  ╰───────────────── grok-4.3 · auto-review ─╯",
    "",
    "  Shift+Tab:mode  │  Ctrl+x:shortcuts",
  ];
  const recap = ["  ┃  ◆ Recap", "  ┃", "  ┃  Added a counter to the payments handler.", "  ┃  Next: Check retries."];

  test("joins the expanded recap beside the composer", () => {
    expect(parse([...recap, ...composer], 0, 0, "grok"))
      .toEqual({ summary: "Added a counter to the payments handler. Next: Check retries." });
  });

  test.each([
    ["collapsed", ["  ┃  ◆ Recap  Added a counter to the payments handler."]],
    ["loading", ["  ┃  ◆ Recap"]],
    ["an error", ["  Couldn't generate recap"]],
    ["a plain message", ["     Recap: Added a counter to the payments handler."]],
    ["an intervening reply", [...recap, "", "     The test results are in."]],
  ] as const)("ignores %s", (_case, lines) => {
    expect(parse([...lines, ...composer], 0, 0, "grok")).toBeNull();
  });

  test("ignores modal overlays", () => {
    expect(parse([...recap, ...composer, "  Esc close"], 0, 0, "grok")).toBeNull();
  });
});

describe("Qwen Code's inset composer", () => {
  const composer = [
    "  ────────────────────────────────────────────",
    "  >   Type your message or @path/to/file",
    "  ──────── Auto mode (shift + tab to cycle) ──",
    "  ➜ proj · qwen3-coder-plus",
  ];
  const recap = [
    "  > /recap",
    "  ※\uFE0E recap: Added a counter to the payments",
    "     handler. Check that retries increment",
    "    the counter only once.",
    "",
  ];

  test("joins wraps from the modern recap layout", () => {
    expect(parse([...recap, ...composer], 0, 0, "qwen"))
      .toEqual({ summary: "Added a counter to the payments handler. Check that retries increment the counter only once." });
  });

  test("excludes the scrollbar when a wrapped draft reduces the transcript height", () => {
    const rows = [
      "  ※\uFE0E recap: Added a replay counter to the       █",
      "    payments handler. Check that retries       █",
      "    increment the counter only once.           █",
      "", composer[0]!, "  > New draft review the payment handler and", "    add a test", ...composer.slice(2),
    ];
    expect(parse(rows, 0, 0, "qwen"))
      .toEqual({ summary: "Added a replay counter to the payments handler. Check that retries increment the counter only once." });
  });

  test("rejects mismatched widths and activity in the composer", () => {
    expect(parse([...recap, ...composer.slice(0, 2), "  ──────── Auto mode (shift + tab to cycle) ─", composer[3]!], 0, 0, "qwen")).toBeNull();
    expect(parse([...recap, ...composer.slice(0, 2), "  ───── Enter to steer · Ctrl+Q to queue ─────", composer[3]!], 0, 0, "qwen")).toBeNull();
  });
});
