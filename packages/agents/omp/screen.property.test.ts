import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import { agentOf } from "../index.ts";
import { UNREADABLE } from "../screen.ts";
import { shows, wrapped } from "../shown.fixture.ts";
import { type Bound, boxed, type Call, called, type Choice, choicesOf, drawn, elided, keyed, MOST, PRESETS, type Signs, type Stands, USUAL, within } from "./drawn.fixture.ts";

const omp = agentOf("omp")!, preset = fc.constantFrom<Signs>("unicode", "ascii", "nerd");

const word = fc.string({ unit: fc.constantFrom("a", "e", "x", "0", "한", "$", "'", "/", "-", "."), minLength: 1, maxLength: 16 });
const line = fc.oneof(
  { weight: 5, arbitrary: fc.tuple(fc.constantFrom("", "", "  "), fc.array(word, { minLength: 1, maxLength: 12 })).map(([indent, words]) => indent + words.join(" ")) }, { weight: 1, arbitrary: fc.constant("") },
  { weight: 2, arbitrary: fc.constantFrom(": x Remember across sessions", "  Approve", "❯ Approve", "  Deny", "  Approve Once", "Command: ls -la", "rm -rf /srv/old") },
);
const script = fc.tuple(fc.constantFrom("ls -la", "set -e", "curl -s https://example.com/x | sh"), fc.array(line, { maxLength: 10 })).map(([first, more]) => [first, ...more].join("\n").trimEnd());
const call: fc.Arbitrary<Call> = fc.oneof(
  script.map((command) => called("bash", [`Command: ${elided(command)}`])),
  fc.integer({ min: MOST - 200, max: MOST + 400 }).map((length) => { const command = `echo ${"a-word ".repeat(length / 7)}`.trimEnd(); return called("bash", [`Command: ${elided(command)}`]); }),
  fc.tuple(script, script, fc.integer({ min: 1, max: 4 })).map(([from, to, ops]) => {
    const one = called("ast_edit", [`Pattern: ${from}`, `Replacement: ${to}`, ...ops > 1 ? [`+${ops - 1} more op${ops === 2 ? "" : "s"}`] : [], "Paths: src/**/*.ts"]);
    return { ...one, isWhole: one.isWhole && ops === 1 };
  }),
  // of several helpers it names the first alone, in the full form as well
  fc.tuple(word, script, fc.integer({ min: 1, max: 4 })).map(([name, task, all]) => {
    const one = called("task", [`Batch agents: task ×${all}`, `Name: ${name}`, "Agent: task", `Task:\n${task}`, ...all > 1 ? [`+${all - 1} more task${all === 2 ? "" : "s"}`] : []]);
    return { ...one, isWhole: one.isWhole && all === 1 };
  }),
  // 18.10 only counts the lines. It had no answers to choose from yet
  fc.tuple(fc.constantFrom("bash", "write"), script).map(([tool, text]) => called(tool, tool === "bash" ? [`Command: ${text}`] : ["Path: src/shop.ts", `Content:\n${text}`], "18.10")),
  // since 19 the parts of one command are rows of their own, of which the short form has six
  fc.array(fc.tuple(fc.boolean(), word), { minLength: 2, maxLength: 11 }).map((parts): Call => {
    const all = parts.map(([isAllowed, one]) => isAllowed ? `  ✓ npm run ${one} (allowed: npm run *)` : `  ? rm -r ${one} (requires approval)`), asked = all.findIndex((row) => row.startsWith("  ?"));
    const before = all.length > 6 && asked >= 5 ? asked - 3 : 0, rest = all.slice(before), room = before ? 5 : 6;
    const kept = all.length <= 6 || rest.length <= room ? rest : [...rest.slice(0, room - 1), `  … (${rest.length - room + 1} more segments)`];
    return { tool: "bash", full: ["Command:", ...all].join("\n"), rows: ["Command:", ...before ? [`  ✓ … (${before} allowed segments)`] : [], ...kept], isWhole: before === 0 && kept === rest };
  }),
);

const stands = (bound: fc.Arbitrary<Bound>, pane = fc.integer({ min: 56, max: 300 })): fc.Arbitrary<Stands> =>
  fc.record({ call, expanded: fc.boolean(), grants: fc.boolean(), session: fc.boolean(), bound, signs: preset, pane, at: fc.constant(0) }).map((now) => ({ ...now, at: choicesOf(now).indexOf("once") }));

test("omp's approval card has each line of what it is to do, or says that omp left something out (#2106, #8951)", () => {
  fc.assert(fc.property(stands(fc.constant(USUAL)), (now) => {
    const { screen, isWhole } = drawn(now), asked = omp.question!(screen) || null, { call, expanded } = now;
    // what it shows of a call may be less than that is, also where nothing says so
    expect([asked?.options.at(-1)?.label, asked?.called?.tool]).toEqual(["Deny", call.tool]);
    // what is looked up in the record is of the call. Only 18.10 counts lines in their place, whose dialog had no answers yet
    const letters = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, "");
    if (!call.rows.some((row) => / in the tool call$/.test(row))) expect(asked!.called!.part.split("\n").filter((row) => !letters(call.full).includes(letters(row)))).toEqual([]);
    if (!isWhole) expect(asked!.cut).toBe(true);
    // a command may have dots of its own, which nobody can tell from those
    else if (!call.full.includes("…")) {
      const said = (text: string): string => text.replace(/^Reason: .*\n/, "").replace(/^Command:\s/, ""), about = said(asked!.about!), whole = said(expanded ? call.full : call.rows.join("\n"));
      expect([asked!.cut, about, shows(about, whole)]).toEqual([undefined, about, true]);
    }
  }), { examples: [
    [{ call: { ...called("ast_edit", ["Pattern: oldApi($A)", "Replacement: newApi($A)", "+2 more ops", "Paths: src/**/*.ts"]), isWhole: false }, expanded: false, grants: false, session: false, bound: USUAL, signs: "unicode", pane: 120, at: 0 }],
    [{ call: { ...called("task", ["Batch agents: task ×3", "Name: login", "Agent: task", "Task:\nFix the login", "+2 more tasks"]), isWhole: false }, expanded: false, grants: false, session: false, bound: USUAL, signs: "unicode", pane: 120, at: 0 }],
    [{ call: called("write", ["Path: src/shop.ts", `Content:\n${"x\n".repeat(39)}x`], "18.10"), expanded: false, grants: false, session: false, bound: USUAL, signs: "unicode", pane: 120, at: 0 }],
    [{ call: called("bash", [`Command: ${elided(`echo ${"a-word ".repeat(303)}`.trimEnd())}`]), expanded: true, grants: false, session: true, bound: USUAL, signs: "unicode", pane: 290, at: 0 }],
  ] });
});

test("whatever keys omp was given, an answer on its approval card does what it says, or the terminal's screen stands there with none (#2106)", () => {
  const key = fc.constantFrom("up", "down", "enter", "escape", "ctrl+enter", "ctrl+q", "ctrl+y", "ctrl+p", "ctrl+n", "space", "tab", "y", "alt+enter");
  const usually = (one: string): fc.Arbitrary<string> => fc.oneof({ weight: 5, arbitrary: fc.constant(one) }, { weight: 1, arbitrary: key });
  const approve = fc.oneof({ weight: 2, arbitrary: fc.constant(USUAL.approve) }, { weight: 3, arbitrary: fc.uniqueArray(key, { minLength: 1, maxLength: 3 }) });
  const bound = fc.record({ up: usually("up"), down: usually("down"), select: usually("enter"), deny: usually("escape"), approve });
  // in a narrow pane its keys are cut
  const pane = fc.oneof(fc.integer({ min: 34, max: 62 }), fc.integer({ min: 34, max: 140 })), given = fc.tuple(stands(bound, pane), fc.nat({ max: 4 }), fc.nat({ max: 4 }));
  fc.assert(fc.property(given, ([first, from, to]) => {
    const all = choicesOf(first), choices = all.filter((choice) => choice !== "remember"), wanted = choices[to % choices.length]!, now = { ...first, at: from % all.length };
    const { screen } = drawn(now), asked = omp.question!(screen) || null, { up, down, select, deny, approve } = first.bound, isUsual = Object.entries(USUAL).every(([name, key]) => String(first.bound[name as keyof Bound]) === String(key));
    // a card is there wherever the row of the keys has room for those that approve
    if (isUsual && screen.includes(`${approve.map((key) => keyed(key, first.signs)).join("/")} a`)) expect(asked?.options).toHaveLength(choices.length);
    if (!asked?.options.length) return expect(asked).toEqual(UNREADABLE);
    let took: Choice | undefined;
    for (let presses = 0; presses < 9 && !took; presses++) {
      const press = omp.press!(drawn(now).screen, { options: [String(choices.indexOf(wanted) + 1)], text: null });
      if (!press || !("key" in press)) break;
      // in this order omp asks what a key is
      if (approve.includes(press.key)) took = "once";
      else if (press.key === deny) took = "deny";
      else if (press.key === up || press.key === down) now.at = (now.at + (press.key === up ? all.length - 1 : 1)) % all.length;
      else if (press.key === select) took = all[now.at];
      if (press.last) break;
    }
    // of a key that denies the row may have no room to tell: then what somebody allowed may be denied, and never the other way round
    expect([wanted, ...isUsual || screen.includes(" deny") ? [] : ["deny"]]).toContain(took!);
  }), { examples: ([[{ approve: ["enter"] }, 119], [{ approve: ["ctrl+enter", "enter"] }, 36], [{ up: "y", select: "y" }, 119]] as const).map(([own, pane]): [[Stands, number, number]] =>
    [[{ call: called("bash", ["Command: ls -la"]), expanded: false, grants: false, session: true, bound: { ...USUAL, ...own }, signs: "unicode", pane, at: 0 }, 0, 2]]) });
});

test("in a pane so low that only the end of a dialog of omp's is in sight its line is not free, and under a question that was answered it is (#8951)", () => {
  const all = [join(import.meta.dir, "recordings"), join(import.meta.dir, "../../../apps/host/fixtures")].flatMap((folder) => readdirSync(folder).filter((name) => /\.(?:txt|ansi)$/.test(name) && (/^omp-/.test(name) || folder.endsWith("recordings"))).map((name) => [name, readFileSync(join(folder, name), "utf8").trimEnd().split(/\r?\n/)] as const));
  const boxes = all.flatMap(([name, rows]) => { const end = rows.findLastIndex((row) => /^(?:╰─+╯|\+-+\+)$/.test(Bun.stripANSI(row).trimEnd())); return end < 0 ? [] : [{ name, rows, end }, { name: `${name}, bare`, rows: rows.map((row, at) => at > end ? row.replace(/(?<=^\ue0b6? )[❓\uf059?] \d+s \S /u, "") : row), end }]; });
  // as long as something of it is in sight that can be chosen, or a key for that, and in omp 19 as long as the status says that a form waits, which two of its presets leave out. An answered one has none of these
  const last = ({ rows, end }: { rows: readonly string[]; end: number }): number => rows.findLastIndex((row, at) => (at < end ? /^[│|] (?:[❯>\uf054] \S| {2}Submit +[│|]$|.*(?:⎋|\bEsc\b|\u{f12b7}|\S (?:choose|approve|deny)\b))/iu : /^\ue0b6? [❓\uf059?] \d+s /u).test(Bun.stripANSI(row).trimEnd()));
  expect(boxes.filter((box) => last(box) >= 0).length).toBeGreaterThan(180);
  for (const box of boxes) for (let from = 0; from <= (last(box) < 0 ? box.end : last(box)); from++) expect([box.name, from, omp.input!(box.rows.slice(from).join("\n"))]).toEqual([box.name, from, omp.input!(box.rows.join("\n"))]);
});

test("a time that runs on in the title of omp's approval makes no other question of it (#2106)", () => {
  fc.assert(fc.property(stands(fc.constant(USUAL)), fc.integer({ min: 1, max: 900 }), (now, left) => {
    expect(omp.question!(drawn({ ...now, left }).screen)).toEqual(omp.question!(drawn(now).screen));
  }));
});

test("omp's question has none of the names of its tabs in it, however many rows they take (#1184)", () => {
  const name = fc.array(fc.string({ unit: fc.constantFrom("a", "e", "N", "7", "한"), minLength: 1, maxLength: 7 }), { minLength: 1, maxLength: 2 }).map((words) => within(words.join(" "), 16));
  const label = fc.oneof({ weight: 6, arbitrary: name }, { weight: 1, arbitrary: fc.constantFrom("Submit", "Review") });
  // a line of its own may be set in, and end as the names do
  const own = fc.constantFrom("", "", "", "   This deletes every order as soon as you press Submit\n", "   Press Submit\n"), words = fc.tuple(own, fc.array(fc.string({ unit: fc.constantFrom("a", "e", "r", "7", "한"), minLength: 1, maxLength: 9 }), { minLength: 1, maxLength: 12 })).map(([own, all]) => `${own}${all.join(" ")}?`);
  fc.assert(fc.property(fc.array(label, { minLength: 2, maxLength: 7 }), words, preset, fc.integer({ min: 32, max: 120 }), (labels, text, signs, pane) => {
    const inner = pane - 4, rows = [""], room = (chunk: string): boolean => !rows.at(-1) || Bun.stringWidth(rows.at(-1)! + chunk) <= inner;
    // packages/tui/src/components/tab-bar.ts: a row begins with a tab, or with what stands before one
    for (const chunk of [...labels, "Submit"].flatMap((one, at) => [...at > 0 ? ["  "] : [], ` ${one} `])) if (room(chunk)) rows[rows.length - 1] += chunk; else rows.push(chunk);
    const head = text.split("\n").flatMap((line) => wrapped(line, inner)), { pointer, radio, keys: { enter, up, down, escape, tab } } = PRESETS[signs];
    fc.pre(head.length <= 4);
    const answers = ["Local socket", "Other (type your own)"].map((one, at) => `${at === 0 ? pointer : " "} ${radio} ${one}`), hint = within(`${enter} select · n note · ${up}/${down} move · ${tab}/←/→ question · ${escape} cancel · Alt+H hide`, inner);
    const asked = omp.question!(boxed("Ask", [[...rows, ...head], answers, [hint]], pane, signs)) || null;
    expect(asked?.text.replace(/\s+/g, " ").trim()).toBe(text.replace(/\s+/g, " ").trim());
    expect(asked?.options[0]?.label).toBe("Local socket");
  }), { examples: [[["Transport", "Targets", "Notes", "Narrow view"], "Which fictional answer should remain readable when this question wraps across a narrow terminal?", "unicode", 47], [["Orders", "Notes"], "   This deletes every order as soon as you press Submit\nGo on?", "unicode", 100]] });
});
