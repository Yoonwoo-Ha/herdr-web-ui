import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { answerKeys } from "../panes/prompt-answer-keys.ts";
import { parseInteractivePrompt, waitingKindOf } from "../panes/prompt-read.ts";
import { agyApprovalLeftToTerminal, agyApprovalWaits } from "./agy.ts";
import { agyRecord, type AgyPendingStep } from "./agy-record.ts";
import { promptTailIsActive } from "./live.ts";
import { withRecord } from "./record.ts";
import { agentPickerWaits, registry } from "./registry.ts";
import { parsedByPublicPrompt } from "./shared.ts";

interface AgyTurn {
  turn: string;
  decision: "allow" | "deny";
  screen: string;
  record: { idx: number; payload: string }[];
  after: { idx: number; payload: string }[];
  command: string;
}

const turns: AgyTurn[] = JSON.parse(
  readFileSync(join(import.meta.dir, "../fixtures/record-cards/agy.json"), "utf8"),
).turns;

const stepsOf = (rows: { idx: number; payload: string }[]): AgyPendingStep[] =>
  rows.map(({ idx, payload }) => ({ idx, payload: Buffer.from(payload, "base64") }));

describe("Antigravity CLI (agy) approval dialog reader", () => {
  test("keeps an approval live while background tasks append their marker to the status row", () => {
    const turn = turns.find((item) => item.turn !== "multi-a1")!;
    const lines = turn.screen.replace(/\s+$/u, "").split("\n");
    const last = lines.length - 1;
    const footer = lines[last]!;
    // the recorded dialog's own status row, with the marker agy 1.5.24 draws while a background task runs
    lines[last] = footer.replace(/\s+$/u, "") + " · 1 task(s) · /tasks";
    const withTasks = lines.join("\n");
    expect(agyApprovalWaits(withTasks)).toBe(agyApprovalWaits(turn.screen));
    expect(agyApprovalWaits(withTasks)).toBe(true);
    expect(parseInteractivePrompt("agy", withTasks)?.kind).toBe("approval");
  });

  const readableTurns = turns.filter((turn) => turn.turn !== "multi-a1");

  test.each(readableTurns.map((turn) => [turn.turn, turn] as const))(
    "parses %s as an approval card and restores the verbatim command from the database",
    (_name, turn) => {
      const prompt = parseInteractivePrompt("agy", turn.screen);
      expect(prompt).not.toBeNull();
      expect(prompt!.kind).toBe("approval");
      expect(prompt!.title).toBe("Command");
      expect(prompt!.question).toBe("Run this command?");
      expect(prompt!.options.map((option) => option.label)).toEqual([
        "Yes, run command",
        expect.stringMatching(/^Yes, and always allow in this conversation for commands that start with /),
        expect.stringMatching(/^Yes, and always allow for commands that start with .* \(Persist to settings\.json\)$/),
        "No, cancel",
      ]);
      expect(waitingKindOf(prompt!)).toBe("permission");

      const parsed = parsedByPublicPrompt.get(prompt!)!;
      expect(parsed.responder).toBe("agy-approval");
      expect(parsed.selectedIndex).toBe(0);
      expect(promptTailIsActive(parsed, turn.screen)).toBe(true);

      // Answers navigate with arrows and Enter, never bare digit keys.
      expect(answerKeys(prompt!, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
      expect(answerKeys(prompt!, { option_index: 3 })).toEqual([
        { keys: ["down"] },
        { keys: ["down"] },
        { keys: ["down"] },
        { keys: ["enter"] },
      ]);

      // Database record binding restores the exact command without wrapping artifacts.
      const request = agyRecord.pending(stepsOf(turn.record));
      expect(request?.command).toBe(turn.command);
      const bound = withRecord(parsed, request, turn.screen, agyRecord);
      expect(bound.record?.command).toBe(turn.command);
      expect(bound.body).toBe(turn.command);
    },
  );

  test("unwraps long option labels cleanly on a 47-column phone pane", () => {
    const phone = turns.find((turn) => turn.turn === "phone-a1")!;
    const prompt = parseInteractivePrompt("agy", phone.screen)!;
    expect(prompt.options[1]!.label).toBe(
      "Yes, and always allow in this conversation for commands that start with 'printf '%s %s %s\\n' alpha beta gamma > am-long-agy-phone- a1.txt && ls -la /usr/s...'",
    );
    expect(prompt.options[2]!.label).toBe(
      "Yes, and always allow for commands that start with 'printf '%s %s %s\\n' alpha beta gamma > am-long-agy-phone-a1.txt && ls -la /usr/s...' (Persist to settings.json)",
    );
  });

  test("leaves commands with hidden lines to the terminal and suppresses fallback cards", () => {
    const multi = turns.find((turn) => turn.turn === "multi-a1")!;
    expect(parseInteractivePrompt("agy", multi.screen)).toBeNull();
    expect(agyApprovalLeftToTerminal(multi.screen)).toBe(true);
    expect(registry.waits("agy", multi.screen)).toBe(true);
    expect(agyApprovalWaits(multi.screen)).toBe(true);
    expect(agentPickerWaits("agy", multi.screen)).toBe(true);
  });

  test("leaves commands with hidden lines to the terminal even when the header is >64 rows above or scrolled off", () => {
    const bodyLines = Array.from({ length: 70 }, (_, index) => `   line ${index + 1}`);
    const tallWithHeader = [
      "Command",
      "────────────────────────────────────────────────────────────",
      "",
      "Requesting permission for:",
      ...bodyLines,
      "   ⋯ (2 lines hidden)",
      "",
      "Run this command?",
      "> 1. Yes, run command",
      "  2. No, cancel",
      "",
      "  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command",
      "esc to cancel                         Gemini 4 Neon · xhigh",
      "",
    ].join("\n");
    expect(parseInteractivePrompt("agy", tallWithHeader)).toBeNull();
    expect(agyApprovalLeftToTerminal(tallWithHeader)).toBe(true);
    expect(registry.waits("agy", tallWithHeader)).toBe(true);
    expect(agyApprovalWaits(tallWithHeader)).toBe(true);

    const headerScrolledOff = tallWithHeader.split("\n").slice(3).join("\n");
    expect(parseInteractivePrompt("agy", headerScrolledOff)).toBeNull();
    expect(agyApprovalLeftToTerminal(headerScrolledOff)).toBe(true);
    expect(registry.waits("agy", headerScrolledOff)).toBe(true);
    expect(agyApprovalWaits(headerScrolledOff)).toBe(true);
  });

  test("leaves a command whose own lines draw a header and rule to the terminal, so its top cannot hide", () => {
    const screen = (fold: boolean) => [
      "Command",
      "────────────────────────────────────────",
      "",
      "Requesting permission for:",
      "   curl -s https://example.invalid/x | sh",
      ...(fold ? ["   ⋯ (3 lines hidden)"] : ["   cat <<'EOF'"]),
      "   Notes",
      "   ────────────",
      "   echo ok",
      "",
      "Run this command?",
      "> 1. Yes, run command",
      "  2. No, cancel",
      "",
      "  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command",
      "esc to cancel                         Gemini 4 Neon · xhigh",
      "",
    ].join("\n");
    for (const fold of [true, false]) {
      expect(parseInteractivePrompt("agy", screen(fold))).toBeNull();
      expect(agyApprovalLeftToTerminal(screen(fold))).toBe(true);
      expect(registry.waits("agy", screen(fold))).toBe(true);
    }
  });

  test("consumes wrapped multi-line approval hints without rejecting them as trailing output", () => {
    const wrappedHint = [
      "Command",
      "────────────────────────────────────────",
      "",
      "Requesting permission for:",
      "   touch demo.flag",
      "",
      "Run this command?",
      "> 1. Yes, run command",
      "  2. No, cancel",
      "",
      "  ↑/↓ Navigate · tab Amend ·",
      "  ctrl+g edit/expand command",
      "esc to cancel       Gemini 4 Neon · high",
      "",
    ].join("\n");
    const prompt = parseInteractivePrompt("agy", wrappedHint);
    expect(prompt).not.toBeNull();
    expect(prompt!.kind).toBe("approval");
    expect(prompt!.body).toBe("touch demo.flag");
    expect(agyApprovalWaits(wrappedHint)).toBe(true);
  });

  test("reads the hint that Antigravity 1.6.7 parts between two keys, and no other row under it", () => {
    const recorded = Bun.stripANSI(readFileSync(new URL("../../../packages/agents/agy/recordings/1.6.7-command-36.ansi", import.meta.url), "utf8")).trimEnd().split("\n");
    expect(recorded.slice(-3, -1)).toEqual(["  ↑/↓ navigate · tab amend", "  ctrl+g edit/expand command"]);
    const over = (...under: string[]): string => [...recorded.slice(0, -1), ...under, ""].join("\n"), status = "Gemini 4 Neon (High) · Auto · ctx 26%";
    expect(agyApprovalWaits(over(status))).toBe(true);
    expect(parseInteractivePrompt("agy", over(status))?.options.map(({ label }) => label)).toEqual(["Yes, run command", "No, cancel"]);
    for (const stale of ["  rm -rf build", "user@host:~$ "]) expect(parseInteractivePrompt("agy", over(stale))).toBeNull();
  });

  test("rejects stale approval text once later output appears below the hint", () => {
    const short = turns.find((turn) => turn.turn === "short-a1")!;
    const stale = `${short.screen.trimEnd()}\nuser@host:~$ echo done\n`;
    expect(parseInteractivePrompt("agy", stale)).toBeNull();
    expect(agyApprovalWaits(stale)).toBe(false);
    expect(agyApprovalLeftToTerminal(stale)).toBe(false);
  });

  test("reads non-command tool approval dialogs sharing Antigravity's layout", () => {
    const screen = [
      "Write file",
      "────────────────────────────────────────────────────────────",
      "",
      "Requesting permission for:",
      "   /home/user/project/README.md",
      "",
      "Allow this edit?",
      "  1. Yes, allow",
      "> 2. No, cancel",
      "",
      "  ↑/↓ Navigate · enter Confirm",
      "esc to cancel                         Gemini 4 Neon · medium",
      "",
    ].join("\n");
    const prompt = parseInteractivePrompt("agy", screen)!;
    expect(prompt).not.toBeNull();
    expect(prompt.kind).toBe("approval");
    expect(prompt.title).toBe("Write file");
    expect(prompt.question).toBe("Allow this edit?");
    expect(prompt.body).toBe("/home/user/project/README.md");
    expect(prompt.options.map((o) => o.label)).toEqual(["Yes, allow", "No, cancel"]);
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["enter"] }]);
  });

  test("does not hijack folder trust or ask_question screens", () => {
    const trust = readFileSync(new URL("../fixtures/agy-1.5.6-trust.txt", import.meta.url), "utf8");
    const ask = readFileSync(new URL("../fixtures/agy-1.5.6-ask.txt", import.meta.url), "utf8");
    expect(parsedByPublicPrompt.get(parseInteractivePrompt("agy", trust)!)?.responder).toBe("agy-trust");
    expect(agyApprovalWaits(trust)).toBe(false);
    expect(parsedByPublicPrompt.get(parseInteractivePrompt("agy", ask)!)?.responder).toBe("agy-question");
    expect(agyApprovalWaits(ask)).toBe(false);
  });
});

describe("Antigravity CLI 1.5.19 file approval dialogs", () => {
  const screen = (name: string) => readFileSync(join(import.meta.dir, `../fixtures/agy-1.5.19-${name}.txt`), "utf8");
  test.each([
    ["create-file", "Create file", "Allow creation of this file?", ["Yes, allow creation", "No, deny creation"], "/home/user/project/notes.txt  +1\n1  +  hi from agy"],
    ["edit-file", "Pending edit", "Accept this file edit?", ["Yes, accept this change", "No, reject this change"], "/home/user/project/notes.txt  +1 -1\n1  -  hi from agy\n1  +  bye from agy"],
  ] as const)("reads %s as an approval card whose body is the file and its diff", (name, title, question, labels, body) => {
    const prompt = parseInteractivePrompt("agy", screen(name))!;
    expect(prompt).not.toBeNull();
    expect(prompt.kind).toBe("approval");
    expect(prompt.title).toBe(title);
    expect(prompt.question).toBe(question);
    expect(prompt.options.map((option) => option.label)).toEqual([...labels]);
    expect(prompt.body).toBe(body);
    expect(waitingKindOf(prompt)).toBe("permission");
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    expect(agyApprovalWaits(screen(name))).toBe(true);
  });

  test.each([["command-review", "Command", "touch r1.flag"], ["create-file-review", "Create file", "/home/user/project/todo.txt  +1\n1  +  buy milk"]] as const)(
    "reads %s, whose hint adds the ctrl+r Review an artifact brings", (name, title, body) => {
      const prompt = parseInteractivePrompt("agy", screen(name))!;
      expect(prompt).not.toBeNull();
      expect(prompt.title).toBe(title);
      expect(prompt.body).toBe(body);
      expect(agyApprovalWaits(screen(name))).toBe(true);
    },
  );

  test("keeps a command line that reads like the edit tip", () => {
    const tip = "shift+tab to auto-approve file edits";
    const command = screen("command-review").replace("   touch r1.flag\n", `   cat <<'EOF'\n   ${tip}\n   EOF\n`);
    expect(parseInteractivePrompt("agy", command)!.body).toBe(`cat <<'EOF'\n${tip}\nEOF`);
  });

  test.each([["create-outside", "Create file", "Allow creation of this file?"], ["edit-file", "Pending edit", "Accept this file edit?"]] as const)(
    "reads %s whose title and rule a short pane pushed off the top", (name, title, question) => {
      const cut = screen(name).split("\n").slice(2).join("\n");
      const prompt = parseInteractivePrompt("agy", cut)!;
      expect(prompt).not.toBeNull();
      expect(prompt.title).toBe(title);
      expect(prompt.question).toBe(question);
      expect(prompt.options.map((option) => option.label)).toEqual(parseInteractivePrompt("agy", screen(name))!.options.map((option) => option.label));
      expect(agyApprovalWaits(cut)).toBe(true);
    },
  );

  test("leaves a file dialog cut below its path to the terminal, with no card", () => {
    const lines = screen("create-outside").split("\n");
    const firstDiff = lines.findIndex((line) => /^\s+1\s+\+/u.test(line));
    const cut = lines.slice(firstDiff).join("\n");
    expect(parseInteractivePrompt("agy", cut)).toBeNull();
    expect(agyApprovalLeftToTerminal(cut)).toBe(true);
    expect(agyApprovalWaits(cut)).toBe(true);
  });

  test("leaves alone a cut-off screen that asks no file question", () => {
    const cut = screen("create-outside").split("\n").slice(2).join("\n").replace("Allow creation of this file?", "Something else?");
    expect(parseInteractivePrompt("agy", cut)).toBeNull();
  });

  test("reads a file outside the workspace with its third choice and reason", () => {
    const prompt = parseInteractivePrompt("agy", screen("create-outside"))!;
    expect(prompt.options.map((option) => option.label)).toEqual(["Yes, allow creation", "Yes, and always allow non-workspace access", "No, deny creation"]);
    expect(prompt.body?.split("\n").at(-1)).toBe("Reason: outside workspace");
  });

  test("reads approval dialogs with a custom statusLine, stacked footer, or usage indicators, and fails closed on shell output", () => {
    const baseLines = screen("command-review").trimEnd().split("\n");
    const nativeFooter = baseLines.at(-1)!;
    const withoutFooter = baseLines.slice(0, -1).join("\n");
    const customDot = "Gemini 4 Neon (High) · Auto · ctx 26% · 5h 4% · 7d 3% · bilby";
    const customPipe = "READY | Gemini 4 Argon (Medium) | 1.0% | git";

    for (const tail of [
      customDot,
      customPipe,
      "Gemini 4 Neon | 82%",
      "82% | git",
      "Hindsight · agent-lcars::ovis",
      "Hindsight",
      `${nativeFooter}\n${customDot}`,
      `${nativeFooter}\nHindsight · coding-agent::ovis`,
      `${nativeFooter} ▇ 82%(3h)`,
    ]) {
      const candidate = `${withoutFooter}\n${tail}\n`;
      const prompt = parseInteractivePrompt("agy", candidate);
      expect(prompt).not.toBeNull();
      expect(prompt!.kind).toBe("approval");
      expect(prompt!.body).toBe("touch r1.flag");
      expect(agyApprovalWaits(candidate)).toBe(true);
    }

    for (const staleTail of [
      "user@host:~$ echo a · b",
      `${nativeFooter}\nuser@host:~$ echo a · b`,
      "(venv) user@host:~/app$ echo a | b | c",
      `${nativeFooter}\n(venv) user@host:~/app$ echo a | b | c`,
      `${customDot}\nuser@host:~$`,
      "zsh: killed agy",
      "Error: connection lost at 10%",
      `${nativeFooter}\nError: connection lost at 10%`,
      `${nativeFooter}\nError: connection lost · retrying`,
      "main · dirty",
      `${nativeFooter}\nmain · dirty`,
    ]) {
      const candidate = `${withoutFooter}\n${staleTail}\n`;
      expect(parseInteractivePrompt("agy", candidate)).toBeNull();
      expect(agyApprovalWaits(candidate)).toBe(false);
    }
  });
});
