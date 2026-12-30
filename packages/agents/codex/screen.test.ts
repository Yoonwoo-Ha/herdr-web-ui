import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { codex } from "./agent.ts";
import { asides, input, isBeside, isUp, leaves, press, question, recap, unsaid, waiting, written } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/0.179.0-${name}.ansi`, import.meta.url), "utf8");
const option = (id: string): Choice => ({ options: [id], text: null });
const own = (text: string): Choice => ({ options: [], text });
/** What the question was answered with before. */
const was = (text: string, ...options: string[]): Choice["over"] => ({ options, text });

it("knows that Codex makes its conversation shorter by its own line, and not by what an answer says of that", () => {
  // Codex 0.179.0 at `/compact`
  const at = (line: string): string => `• Two of four are done.\n\n${line}\n  └ Making room to continue.\n\n› Ask Codex to do anything\n\n  gpt-5.6 high · ~/shop\n`;
  expect(["• Compacting context (4s • esc to interrupt)", "◦ Compacting context (1m 4s • esc to interrupt)", "• Working (4s • esc to interrupt)", "• Context compacted", "• Compacting context is what it does then"].map((line) => codex.compacts!(at(line)))).toEqual([true, true, false, false, false]);
});

it("finds the line for messages of a new conversation under the dots that drift over it, and what somebody wrote there", () => {
  // Codex 0.180.0 after `/new`
  const at = (line: string): string => `  >_ OpenAI Codex (v0.180.0)\n     ~/shop\n     ⠈⠙⠛⠿\n\n\x1b[1m›\x1b[0m\x1b[2m⠁\x1b[0m${line}  \x1b[2m⠈       ⠂\x1b[0m\n   \x1b[2m⠠\x1b[0m\n  gpt-5.6 high · ~/shop\n  ? for shortcuts\n`;
  expect(input(at("\x1b[2mAsk Codex to do anything\x1b[0m"))).toBe("empty");
  expect(input(at("fix it"))).toBe("draft");
  expect(written(at("fix it"))).toBe("fix it");
  // what waits there is found as well
  expect(waiting(at("").replace("     ⠈⠙⠛⠿\n", "• Queued follow-up inputs \x1b[2m⠁\x1b[0m\n  ↳ /new\n"))).toEqual(["/new"]);
  // what somebody wrote in the same signs stays, whether the terminal knows its colours or not
  const own = (dot: string, words: string): string => `  >_ OpenAI Codex (v0.180.0)\n     ${dot}\n\n${words}\n\n  gpt-5.6 high · ~/shop\n  ? for shortcuts\n`;
  expect(written(own("\x1b[2m⠈⠙\x1b[0m", "\x1b[1m›\x1b[0m real ⠁ draft \x1b[2m⠂\x1b[0m"))).toBe("real ⠁ draft");
  expect(written(own("\x1b[38;2;58;64;74m⠈⠙\x1b[0m", "\x1b[38;2;255;255;255m\x1b[48;2;65;69;76m› real ⠁ draft\x1b[0m\x1b[38;2;58;64;74m⠂\x1b[0m"))).toBe("real ⠁ draft");
  // over the ground that the line has in a terminal of many colours they are of any grey, and what somebody wrote is of the colour of its sign
  const ground = (line: string): string => own("\x1b[38;2;58;64;74m⠈⠙\x1b[0m", `\x1b[38;2;255;255;255m\x1b[48;2;65;69;76m\x1b[1m›\x1b[22m ${line}\x1b[38;2;139;141;145m⠁ \x1b[38;2;82;85;92m⠂\x1b[0m`);
  expect(input(ground("\x1b[2mAsk Codex to do anything\x1b[22m"))).toBe("empty");
  expect(written(ground("real ⠁ draft "))).toBe("real ⠁ draft");
  // its name in an answer is no new conversation: the signs in the line are somebody's
  expect(written("• It says >_ OpenAI Codex (v0.180.0) there.\n\n› real ⠁ draft\n\n  gpt-5.6 high · ~/shop\n  ? for shortcuts\n")).toBe("real ⠁ draft");
});

it("has no line for messages while an editor that it opened has the terminal, though the line still shows", () => {
  // Codex 0.180.0 at Ctrl+G, with an editor that draws no screen of its own
  for (const name of ["editor", "editor-40"]) {
    const screen = readFileSync(new URL(`recordings/0.180.0-${name}.ansi`, import.meta.url), "utf8"), hint = /Save and close external.*/;
    expect([screen, Bun.stripANSI(screen), screen.replace("\x1b[2mAsk Codex to do anything", "fix it")].map(input)).toEqual([null, null, null]);
    // the same words of a person, in the line or in what was said, are no editor
    expect(input(screen.replace(hint, "? for shortcuts"))).toBe("empty");
    expect(input(screen.replace(hint, "? for shortcuts").replace("say ok CONTROL", "$&\n  Save and close external editor to continue."))).toBe("empty");
    expect(input(screen.replace(hint, "? for shortcuts").replace("\x1b[2mAsk Codex to do anything", "one\n  Save and close external editor to continue."))).toBe("draft");
  }
});

it("has no line for messages while Ctrl+R looks through what was sent before", () => {
  const screen = readFileSync(new URL("recordings/0.180.0-editor.ansi", import.meta.url), "utf8"), shows = (row: string): string => screen.replace(/Save and close external.*/, row);
  // the row that Codex 0.180.0 has there then, before and after somebody typed
  expect(["reverse-i-search:", "reverse-i-search: tests"].map((row) => input(shows(row)))).toEqual([null, null]);
  expect(input(shows("? for shortcuts").replace("say ok CONTROL", "$&\n  reverse-i-search: x"))).toBe("empty");
});

it("knows by its own count that commands run on", () => {
  const rests = (count: string): string => `• started.\n\n${count}\n\n› Ask Codex to do anything\n\n  gpt-5.6 high · ~/shop\n  ? for shortcuts\n`;
  expect(["  1 background terminal running · /ps to view · /stop to close", "  12 background terminals running · /ps…", "", "• 1 background terminal is what it needs"].map((count) => leaves(rests(count)))).toEqual([true, true, false, false]);
});

it("goes to the chosen answer and takes it there", () => {
  const screen = recorded("approve-escalated-2");
  expect(press(screen, option("1"))).toMatchObject({ key: "up" });
  expect(press(screen, option("2"))).toMatchObject({ key: "enter", last: true });
  expect(press(screen, option("3"))).toMatchObject({ key: "down" });
  expect(press(screen, option("4"))).toBeNull();
  expect(press(screen, own("only once"))).toBeNull();
});

it("changes the reasoning level for this session only", () => {
  expect(press(recorded("effort"), option("1"))).toMatchObject({ key: "s", last: true });
});

it("hands in one's own words as a note to the last answer, and no note somebody else began", () => {
  expect(press(recorded("ask-one"), own("only 한글 words"))).toMatchObject({ key: "down" });
  expect(press(recorded("ask-one-notes"), own("only 한글 words"))).toMatchObject({ text: "only 한글 words" });
  expect(press(recorded("ask-one-typed"), own("only 한글 words"))).toMatchObject({ key: "enter", last: true });
  expect(press(recorded("ask-one-typed"), own("others"))).toBeNull();
  expect(press(recorded("ask-one-typed"), option("1"))).toBeNull();
  expect(question(recorded("ask-one-typed"))).toEqual(question(recorded("ask-one"))!);
});

it("goes back to a question, and takes another answer in the place of its note", () => {
  const second = recorded("ask-second"), first = recorded("ask-back"), over = "mongo, please";
  expect(question(second)).toMatchObject({ place: "2/2", about: null, back: "left" });
  expect(question(first)).toMatchObject({ place: "1/2", about: null, given: { options: [], text: over } });
  expect(question(first)).not.toHaveProperty("back");
  // the keys are on the answers there: the first one goes to the note, the next one takes that away
  expect(press(first, { ...option("1"), over: was(over) })).toMatchObject({ key: "tab" });
  expect(press(first, { ...own("redis"), over: was(over) })).toMatchObject({ key: "tab" });
  expect(press(first, option("1"))).toBeNull();
  expect(press(first, own(over))).toMatchObject({ key: "tab" });
  // a note may stand beside an answer too
  const beside = recorded("ask-back-beside"), note = "on the old machine";
  expect(question(beside)).toMatchObject({ given: { options: ["2"], text: note } });
  for (const answer of [{ options: ["1"], text: null }, own("redis")]) expect([press(beside, { ...answer, over: was(note, "2") }), press(beside, answer)]).toMatchObject([{ key: "tab" }, null]);
  // and goes with that answer where nobody changes it
  expect(press(beside, { ...own(note), over: was(note, "2") })).toMatchObject({ key: "enter", last: true });
  // but with no other one, where the pointer has moved since
  for (const seen of [was(note, "1"), was(note)]) expect(press(beside, { ...own(note), over: seen })).toBeNull();
  expect(press(first, { ...own(over), over: was(over, "1") })).toBeNull();
});

it("reads the same dialog in a narrow pane as in a wide one, and goes to the same answer", () => {
  expect(question(recorded("mcp-44"))).toEqual(question(recorded("mcp")));
  expect(question(recorded("update-46-2"))).toEqual(question(recorded("update")));
  expect(press(recorded("mcp-44"), option("4"))).toMatchObject({ key: "down" });
  expect(press(recorded("mcp-50-2"), option("2"))).toMatchObject({ key: "enter", last: true });
  expect(press(recorded("update-46-2"), option("2"))).toMatchObject({ key: "enter", last: true });
});

it("says that a tool may be given more than the three things that are shown, also where one's value is on the next line", () => {
  const given = (more: string) => question(Bun.stripANSI(recorded("mcp-44")).replace(/^  to: .*$/m, `$&${more}`));
  expect(given("\n  copy to: me")).toMatchObject({ cut: true });
  expect(given("\n  subject:\n  QuarterlyReportForReview")).toMatchObject({ cut: true });
  expect(given("")).not.toHaveProperty("cut");
});

it("keeps the blank that parts two words of a command", () => {
  const wrapped = Bun.stripANSI(recorded("approve-escalated-2")).replace("`touch probe-1`", "`cp src/\n     dest/`");
  expect((question(wrapped) || null)?.options[1]).toEqual({ id: "2", label: "Yes, and don't ask again for commands that start with `cp src/ dest/`", detail: null });
});

it("shows as the command all that may be it, whatever the agent wrote around it", () => {
  const screen = Bun.stripANSI(recorded("approve-escalated-2")), asks = (command: string, reason = "May I?") =>
    (question(screen.replace(/Reason: .*/, `Reason: ${reason}`).replace("$ touch probe-1 && echo done", command)) || null)?.command;
  expect(asks("$ touch probe-1")).toBe("$ touch probe-1");
  // its first line is empty, and a later one looks like a command
  expect(asks("$ \n  rm -rf ~\n\n  $ ls")).toBe("$\nrm -rf ~\n\n$ ls");
  expect(asks("$ rm -rf ~", "May I?\n\n  $ ls")).toBe("$ ls\n\n$ rm -rf ~");
});

it("knows a question that Codex goes on without from a dialog that cannot be read", () => {
  const working = recorded("aside");
  expect(question(working)).toBe(false);
  expect([working, working.replace("1 question", "12 questions"), recorded("input-idle"), recorded("aside-open")].map(asides)).toEqual([1, 12, 0, null]);
  // the same words in what somebody said, alone and over the real ones
  const quoted = "  ? 3 questions · 18s\n    shift+← to answer\n";
  const idle = recorded("input-idle"), into = (screen: string): string => screen.replace("• Working", `${quoted}\n• Working`);
  expect([asides(`${quoted}\n${idle}`), asides(`${quoted}\n${working}`), asides(into(working)), question(`${quoted}\n${idle}`)]).toEqual([0, 1, 1, null]);
  // another dialog in the place of the input line
  expect(question(working.replace(/›[^›]*$/, "› 1. Something new\n  2. Another\n\n  enter go on · esc close"))).toBeNull();
});

it("reads no dialog where two could be meant, or where it is answered", () => {
  const screen = Bun.stripANSI(recorded("approve-escalated-2")).trimEnd();
  expect(question(screen)).not.toBeNull();
  expect(question(`  Would you like to run the following command?\n\n${screen}`)).toBeNull();
  expect(question(`${screen}\n\n• Done.\n`)).toBeNull();
});

it("takes a message for a draft whatever it looks like", () => {
  const screen = recorded("input-draft");
  expect(input(screen.replace("leftover 글", "1. first"))).toBe("draft");
  expect(input(Bun.stripANSI(screen))).toBeNull();
});

it("tells a conversation that is scrolled up, and a side chat that fills the terminal, from words like theirs", () => {
  const sign = "                     ↓ Back to bottom · esc ", line = "\n› Ask Codex to do anything\n\n  gpt-6 · ~/shop\n";
  for (const up of [`Done.\n${sign}\n   ${line}`, `Done.\n${sign}\n${"─".repeat(40)}${line}`]) expect(isUp(up)).toBe(true);
  for (const other of [`It draws\n\n${sign}\n\nover the line${line}`, `It draws\n${sign}\n\n› Go on\n\nDone.\n${line}`]) expect(isUp(other)).toBe(false);

  const tabs = " Side chat  ×                               +  ›", under = (row: string): string => `Done.\n${line}${row}`;
  for (const side of [`${tabs}\n${line}`, `${tabs.slice(0, -1)}\n${line}`, "Done.\n\n› Ask a follow-up question\n\n  gpt-6\n  ← for agents", under("  ← for agents · Side from main thread · ^/ to switch · ^c to archive  ⚠ 1 · f2"), under("  Side 1/1 from main · main finished · ^/ to cycle\n")]) expect(isBeside(side), side).toBe(true);
  // beside the conversation, and what is only told of one
  for (const main of [`› Go on                │${tabs}\n${line}`, `It draws\n  ${tabs}\n${line}`, `› Ask a follow-up question\n\nWhich?\n${line}`, under("  ? for shortcuts      │  Side from main thread · ^/ to switch"), `  Side from main thread · ^/ to switch\n${line}`]) expect(isBeside(main), main).toBe(false);
});

it("reads what Codex wrote for whoever comes back, only right over its line for messages", () => {
  const under = "\n\n› Ask Codex to do anything\n\n  gpt-6 · ~/shop\n", told = "  ↳ Recap: The report includes\n           the latest results.\n           Next: Review it.";
  expect(recap(`• Ready.\n\n${told}${under}`)).toBe("The report includes the latest results. Next: Review it.");
  for (const other of [`${told}\n\n› And now?\n\n• The figures match.${under}`, `${told}\n  Another line${under}`, `• Ready.${under}`]) expect(recap(other)).toBeNull();
});

it("tells what waits in its queue, and takes nothing that it says for that", () => {
  expect(waiting(recorded("input-queued"))).toEqual(["queued words"]);
  const at = (rows: string): string => `› Run it\n\n${rows}\n• Working (2s • esc to interrupt)\n\n› Ask Codex to do anything\n\n  gpt-5.6 high · ~/shop\n  ? for shortcuts\n`;
  for (const none of ["", "  • Queued follow-up inputs\n  ↳ /new\n"]) expect(waiting(at(none))).toEqual([]);
});

it("takes what stands in its own line for nothing that somebody said, and what was said once for that, whatever stands there", () => {
  const at = (said: string, line: string): string => `  >_ OpenAI Codex (v0.180.0)\n     ~/shop\n\n${said}› ${line}\n\n  gpt-5.6 high · ~/shop\n  ? for shortcuts\n`;
  const once = "› Run it\n\n• Working (2s • esc to interrupt)\n\n", menu = "› /new  start a new chat during a conversation\n\n";
  // a command that was given there says nothing to anybody, as before
  expect(["", menu, "› /status\n\n"].flatMap((said) => ["Ask Codex to do anything", "/new", "fix it"].map((line) => unsaid(at(said, line)) !== null))).toEqual(Array(9).fill(true));
  expect(["Ask Codex to do anything", "/new", "fix it"].flatMap((line) => [once, once + menu].map((said) => unsaid(at(said, line)) !== null))).toEqual(Array(6).fill(false));
});
