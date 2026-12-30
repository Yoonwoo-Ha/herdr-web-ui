import { describe, expect, it, spyOn } from "bun:test";
import { type Fixture, withOwner } from "../../core/agy-owner-gate.fake.ts";
import * as herdr from "../../herdr/client.ts";
import { agyBinding, agySelection } from "../../panes/agy-selection.ts";
import { inputLedger, typingOf } from "../../terminal/input-ledger.ts";

const rule = "─".repeat(52);
const banner = `Antigravity CLI 1.6.1\n/project\n${rule}`;
const empty = `${banner}\n>\n${rule}\n? for shortcuts`;
const box = (draft: string) => `${banner}\n> ${draft}\n${rule}`;
const lines = Array.from({ length: 18 }, (_, n) => `Read file ${n}`).join("\n");
const muted = (value: string) => `\x1b[38;2;126;134;173m${value}\x1b[0m`;
const long = "🌱".repeat(1001) + "\n\nReport back.";

async function submit(f: Fixture, text: string, screen: string, initial = empty) {
  f.unwritten(() => f.writes.length ? screen : initial);
  const selection = await agySelection(f.id);
  expect(selection).toContain("unwritten:agy:");
  const target = agyBinding(f.pane, selection, "runtime")!;
  await f.delivery.pendingFrames.submit(f.connect(), {
    type: "submit", id: 1, pane_id: f.id, delivery: "immediate", agent_only: true, expected_target: target,
    text, payload: text.replace(/\n/g, "\r"),
  });
  await f.settle();
}

describe.if(process.platform === "linux")("Agy 1.6 first paste", () => {
  for (const [text, draft] of [[lines, "[Pasted text #1 +18 lines]"], [long, "[Pasted text #1 1015 chars]"]] as const) {
    it(`sends exactly one Enter for ${draft} on herdr`, () => withOwner(async f => {
      await submit(f, text, box(draft));
      expect(f.replies).toMatchObject([{ ok: true }]);
      expect(f.writes).toEqual([`A:pane.send_text:${text}`, "A:pane.send_keys:Enter"]);
      expect(await agySelection(f.id)).toBeNull();
    }));

    it(`sends exactly one Enter for ${draft} on hc`, () => withOwner(async f => {
      await f.withCore(async () => {
        await submit(f, text, box(draft));
        return 0;
      }, () => {});
      expect(f.replies).toMatchObject([{ ok: true }]);
      expect(f.writes).toEqual([`A:hc.input:\x1b[200~${text}\x1b[201~`, "A:hc.input:\r"]);
    }));
  }

  const folded = "[Pasted text #1 +18 lines]";
  // Agy 1.6.1's muted status colors on the trust screen. The editor rows are simulated.
  it.each([
    ["terminal", "38;5;8", "hint"], ["light", "38;2;95;99;104", "hint"], ["dark", "38;2;154;160;166", "hint"],
    ["terminal", "38;5;8", "typed"], ["light", "38;2;95;99;104", "typed"], ["dark", "38;2;154;160;166", "typed"],
    ["terminal", "38;5;8", "changed"], ["terminal", "38;5;8", "unreadable"], ["terminal", "38;5;8", "grey fold"],
    ["terminal", "38;5;8", "typed during attach"], ["dark", "38;2;154;160;166", "typed during attach"],
    ["light", "38;2;95;99;104", "wrapped"], ["dark", "38;2;154;160;166", "typed continuation"],
  ] as const)("checks the last colors of a first Agy mode hint (%s, %s, %s)", (_scheme, muted, mode) => withOwner(async f => {
    const wrap = mode === "wrapped" || mode === "typed continuation";
    const hint = mode === "grey fold" ? folded : "Auto mode: edits & safe commands auto-approved" + (wrap ? "\n  " : " ") + "(shift+tab to cycle)";
    const screen = empty.replace("\n>\n", `\n> ${hint}\n`);
    const read = herdr.paneRead;
    const reads: string[] = [];
    let typed = mode === "typed";
    using _screen = spyOn(herdr, "paneRead").mockImplementation(async (request, ...args) => {
      const reply = await read(request, ...args);
      if (f.writes.length) return reply;
      reads.push(`${request.source}/${request.format}`);
      if (request.format !== "ansi") return reply;
      if (mode === "unreadable") throw new Error("lost viewport");
      const colored = (value: string, color: string = muted) => `\x1b[${color}m${value}\x1b[0m`;
      const content = mode === "changed" ? "other hint" : hint;
      const rendered = content.split("\n").map((line, i) =>
        colored(line, typed || (i === 1 && mode === "typed continuation") ? "39" : muted)).join("\n");
      return { ...reply, text: screen.replace(hint, rendered).replace("? for shortcuts", colored("? for shortcuts")) };
    });
    if (mode === "typed during attach") {
      await f.withCore(async () => {
        await submit(f, lines, box(folded), screen);
        return 0;
      }, () => { typed = true; });
      expect(typed).toBeTrue();
    } else await submit(f, lines, box(folded), screen);
    if (mode === "hint" || mode === "wrapped") {
      expect(f.replies).toMatchObject([{ ok: true }]);
      expect(f.writes).toEqual([`A:pane.send_text:${lines}`, "A:pane.send_keys:Enter"]);
      expect(reads.at(-1)).toBe("visible/ansi");
      expect(reads.at(-2)).toBe("detection/text");
    } else {
      expect(f.replies).toMatchObject([{ ok: false, code: "input_draft" }]);
      expect(f.writes).toEqual([]);
    }
  }));

  it.each([
    ["cursor reply", "hello", "hello", "\x1b[12;24R"],
    ["fold and cursor reply", lines, folded, "\x1b[12;24R"],
    ["fold and device attributes", lines, folded, "\x1b[?1;2c"],
    ["fold and focus reply", lines, folded, "\x1b[I"],
  ] as const)("keeps the first Enter after a viewer write (%s)", (_name, text, draft, automatic) => withOwner(async f => {
    f.hooks.read = () => {
      if (!f.writes.length) return;
      delete f.hooks.read;
      inputLedger.record(f.id, typingOf("viewer", automatic));
    };
    await submit(f, text, box(draft));
    expect(f.writes).toEqual([`A:pane.send_text:${text}`, "A:pane.send_keys:Enter"]);
    expect(f.replies).toMatchObject([{ ok: true }]);
  }));

  it("withholds Enter when a writer intervenes even if the visible draft still matches", () => withOwner(async f => {
    await f.withCore(async () => {
      await submit(f, "hello", box("hello"));
      return 0;
    }, () => { if (f.writes.length) inputLedger.record(f.id, typingOf("other")); });
    expect(f.writes).toEqual(["A:hc.input:\x1b[200~hello\x1b[201~"]);
    expect(f.replies).toMatchObject([{ ok: false }]);
  }));

  it.each([false, true])("checks input between the paste and hc's close acknowledgement (reply %s)", reply => withOwner(async f => {
    let intervened = false;
    f.hooks.closing = () => {
      if (f.writes.length !== 1) return;
      intervened = true;
      inputLedger.record(f.id, typingOf("other", reply ? "\x1b[0n" : undefined));
    };
    await f.withCore(async () => {
      await submit(f, lines, box(folded));
      return 0;
    }, () => {});
    expect(intervened).toBeTrue();
    expect(f.writes).toEqual([`A:hc.input:\x1b[200~${lines}\x1b[201~`, ...(reply ? ["A:hc.input:\r"] : [])]);
    expect(f.replies).toMatchObject([{ ok: reply }]);
  }));

  it("leaves a fold already in the editor untouched", () => withOwner(async f => {
    await submit(f, lines, box(folded), box(folded) + "\n? for shortcuts");
    expect(f.writes).toEqual([]);
    expect(f.replies).toMatchObject([{ ok: false, code: "input_draft" }]);
  }));

  it("keeps the input guard when an older Agy verifies only the banner and footer", () => withOwner(async f => {
    const earlier = (screen: string) => screen.replace("1.6.1", "1.5.31");
    f.hooks.read = () => {
      if (!f.writes.length) return;
      delete f.hooks.read;
      inputLedger.record(f.id, typingOf("other"));
    };
    await submit(f, lines, earlier(box(folded) + "\n? for shortcuts"), earlier(empty));
    expect(f.writes).toEqual([`A:pane.send_text:${lines}`]);
    expect(f.replies).toMatchObject([{ ok: false }]);
  }));

  it("checks the whole paste's code point count, including the task suffix", () => withOwner(async f => {
    await submit(f, long, box("[Pasted text #1 1001 chars]"));
    expect(f.writes).toEqual([`A:pane.send_text:${long}`]);
  }));

  it("rechecks the folded draft after hc attaches to send Enter", () => withOwner(async f => {
    await f.withCore(async () => {
      await submit(f, lines, box(folded));
      return 0;
    }, () => { if (f.writes.length) f.hooks.idleScreen = () => box(folded + " edit"); });
    expect(f.writes).toEqual([`A:hc.input:\x1b[200~${lines}\x1b[201~`]);
    expect(f.replies).toMatchObject([{ ok: false }]);
  }));

  it.each([
    box("[Pasted text #2 +18 lines]"), box("[Pasted text #1 +17 lines]"),
    box("other " + folded), box(folded + "\n  other"), box(folded) + "\nSwitch Model",
    box(folded).replace("/project", "✦ earlier reply"), box(folded).replace(/─+$/u, rule.slice(1)),
    box(folded) + "\nesc to cancel", box(folded) + "\nDo you trust this folder?",
  ])("withholds Enter on a changed first screen (%#)", screen => withOwner(async f => {
    await submit(f, lines, screen);
    expect(f.writes).toEqual([`A:pane.send_text:${lines}`]);
    expect(f.replies).toMatchObject([{ ok: false, code: "pasted_not_sent" }]);
  }));

  for (const change of ["input", "conversation"]) {
    it(`withholds Enter after intervening ${change} even with the expected fold`, () => withOwner(async f => {
      f.hooks.read = () => {
        if (!f.writes.length) return;
        delete f.hooks.read;
        if (change === "input") inputLedger.record(f.id, typingOf("other"));
        else f.move("B");
      };
      await submit(f, lines, box(folded));
      expect(f.writes).toEqual([`A:pane.send_text:${lines}`]);
      expect(f.replies).toMatchObject([{ ok: false }]);
    }));
  }

  it.each([
    ["empty statusLine", "", ">"],
    ["empty statusLine with mode hint", "", "> Accept-edits mode: file edits auto-approved (shift+tab to cycle)"],
    ["Hindsight statusLine with mode hint", "\nHindsight · agent-lcars::ovis", "> Accept-edits mode: file edits auto-approved (shift+tab to cycle)"],
    ["empty statusLine with mode hint wrapped in its keys", "", "> Auto mode: edits & safe commands\n  auto-approved (shift+tab to\n  cycle)"],
    ["stacked statusLine with mode hint", "\n? for shortcuts                  Gemini Carbon · medium\nHindsight · agent-lcars::ovis", "> Accept-edits mode: file edits auto-approved (shift+tab to cycle)"],
    ["stacked statusLine with mode hint over three rows", "\n? for shortcuts                  Gemini Carbon · medium\nHindsight · agent-lcars::ovis", "> Auto mode: edits & safe commands\n  auto-approved (shift+tab to\n  cycle)"],
    ["native footer with mode hint over three rows", "\n? for shortcuts", "> Auto mode: edits & safe commands\n  auto-approved (shift+tab to\n  cycle)"],
  ] as const)("delivers the first Chat message on hc when %s replaces or stacks the footer", (_label, tail, promptRow) => withOwner(async f => {
    const startScreen = `${banner.replace("1.6.1", "1.6.4")}\n${promptRow}\n${rule}${tail}`;
    const afterPaste = `${banner.replace("1.6.1", "1.6.4")}\n> hello from chat\n${rule}${/\nHindsight.*$/u.exec(tail)?.[0] ?? ""}`;
    const hintText = promptRow.slice(2);
    const read = herdr.paneRead;
    using _ansi = spyOn(herdr, "paneRead").mockImplementation(async (request, ...args) => {
      const reply = await read(request, ...args);
      if (f.writes.length || request.format !== "ansi" || !hintText) return reply;
      return { ...reply, text: reply.text.replace(hintText, hintText.split("\n").map(muted).join("\n")).replace("? for shortcuts", muted("? for shortcuts")) };
    });
    // Brand-new pane never yet visited before the first Chat submit arrives, then queued/targeted send on hc.
    f.unwritten(() => f.writes.length ? afterPaste : startScreen);
    await f.delivery.pendingFrames.submit(f.connect(), {
      type: "submit", id: 1, pane_id: f.id, delivery: "immediate",
      text: "hello from chat", payload: "hello from chat",
    });
    await f.settle();
    expect(f.replies).toMatchObject([{ ok: true }]);
    expect(f.writes).toEqual(["A:agent.prompt:hello from chat"]);

    f.replies.length = 0;
    f.writes.length = 0;
    await f.withCore(async () => {
      await submit(f, "hello from chat", afterPaste, startScreen);
      return 0;
    }, () => {});
    expect(f.replies).toMatchObject([{ ok: true }]);
    expect(f.writes).toEqual(["A:hc.input:\x1b[200~hello from chat\x1b[201~", "A:hc.input:\r"]);
  }, { fresh: true }));

  it.each([
    ["in one row", "Accept-edits mode: file edits auto-approved (shift+tab to cycle)", ""],
    ["wrapped in its keys", "Auto mode: edits & safe commands\n  auto-approved (shift+tab to\n  cycle)", ""],
    ["wrapped in its keys, over a footer", "Auto mode: edits & safe commands auto-approved (shift+tab to\n  cycle)", "\n? for shortcuts"],
    ["over three rows, over a stacked footer", "Auto mode: edits & safe commands\n  auto-approved (shift+tab to\n  cycle)", "\n? for shortcuts                  Gemini Carbon · medium\nHindsight · agent-lcars::ovis"],
    ["wrapped inside a word", "Auto mode: edits & safe commands auto-approved (shift+t\n  ab to cycle)", ""],
  ])("refuses typed mode-hint words on a start screen as input_draft (%s)", (_label, hintText, tail) => withOwner(async f => {
    const startScreen = `${banner.replace("1.6.1", "1.6.4")}\n> ${hintText}\n${rule}${tail}`;
    const read = herdr.paneRead;
    using _ansi = spyOn(herdr, "paneRead").mockImplementation(async (request, ...args) => {
      const reply = await read(request, ...args);
      if (request.format !== "ansi") return reply;
      // only its last row is typed: all else is as muted as a hint would be
      const rows = hintText.split("\n"), typedRow = rows.pop()!;
      return { ...reply, text: reply.text.replace(hintText, [...rows.map(muted), `\x1b[39m${typedRow}\x1b[0m`].join("\n")).replace("? for shortcuts", muted("? for shortcuts")) };
    });
    await submit(f, "hello", box("hello"), startScreen);
    expect(f.replies).toMatchObject([{ ok: false, code: "input_draft" }]);
    expect(f.writes).toEqual([]);
  }));
});
