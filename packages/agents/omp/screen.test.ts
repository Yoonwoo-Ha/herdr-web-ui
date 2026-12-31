import { expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { hasRow } from "./commands.ts";
import { input, press, question, queued, takes } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/${name}`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string): Choice => ({ options: [], text });

it("approves for once, for the session, for a folder, or not at all", () => {
  const plain = recorded("18.13.2-approval-ascii.txt"), folders = recorded("18.13.2-approval-grants.txt");
  expect(press(plain, option("1"))).toMatchObject({ key: "enter", last: true });
  expect(press(plain, option("3"))).toMatchObject({ key: "down" });
  expect(press(folders, option("1"))).toMatchObject({ key: "up" });
  expect(press(folders, option("3"))).toMatchObject({ key: "enter", last: true });
  // the pointer is on the box over the answers
  expect(press(folders.replace("❯ Approve Once", "  Approve Once").replace("  ☐ Remember", "❯ ☐ Remember"), option("1"))).toMatchObject({ key: "down" });
});

it("ticks what is chosen, then hands it in", () => {
  const several = recorded("18.12.6-ask-multi.txt");
  expect(press(several, option("1"))).toMatchObject({ key: "space" });
  expect(press(several, option("2"))).toMatchObject({ key: "down" });
  expect(press(several.replace("❯ ☐", "❯ ☑"), option("1"))).toMatchObject({ key: "enter", last: true });
  // Enter would open a line to write on there
  expect(press(several.replace("❯ ☐ Desktop", "  ☑ Desktop").replace("  ☐ Other", "❯ ☐ Other"), option("1"))).toMatchObject({ key: "up" });
});

it("writes own words in the line or the box that is for them", () => {
  const box = recorded("18.10.4-own-words.txt"), form = recorded("19.4.5-form-wrapped.txt");
  // other words stand in the box
  expect(press(box, own("a note"))).toMatchObject({ key: "ctrl+u" });
  expect(press(form, own("by sea"))).toMatchObject({ key: "down" });
  expect(press(recorded("19.1.0-form-textarea.txt"), option("1"))).toBeNull();
});

it("does not take what omp proposes to say for a draft", () => {
  const proposed = recorded("19.4.5-proposal.ansi");
  expect(proposed).toContain("Understood:");
  expect(input(proposed)).toBe("empty");
  // the same words as somebody types them
  expect(input(proposed.replace(/(╰─ )(Understood:)/, "$1\u001b[38;2;229;229;231m$2"))).toBe("draft");
});

it("asks nothing where part of a question is out of sight or a note has the keys", () => {
  for (const name of ["19.1.1-form-cut.txt", "19.1.0-form-note.txt"]) expect(question(recorded(name))).toBeNull();
});

it("counts the messages that wait, by what they wait for", () => {
  const waits = recorded("19.4.5-queued.ansi");
  expect([queued(waits), queued(waits.replace("to edit", "")), queued(recorded("18.14.0-draft.ansi"))]).toEqual([2, 0, 0]);
});

it("tells which command the pointer of its open list is at, whatever sign stands before that, and leaves alone what it has itself", async () => {
  const open = recorded("18.14.0-slash.ansi"), own = "⬢  model             Model: none selected";
  for (const name of readdirSync(new URL("recordings", import.meta.url)).filter((name) => /\.(?:ansi|txt)$/.test(name))) expect([name, takes(recorded(name), "mo", false)]).toEqual([name, name === "18.14.0-slash.ansi" ? 1 : null]);
  expect(["model", "mode", "modelpreset", "move", "Model:", "none"].map((name) => takes(open, name, false))).toEqual([1, 1, 0, 0, 0, 0]);
  // what somebody has added says of itself what they like, has a name that may begin with a sign, and before that one as the others or, among plain signs, none
  const named = (shown: string, name: string): number | null => takes(open.replace(own, `${shown}  start all of it anew`.padEnd(own.length)), name, false);
  expect(["restart", "✦  restart", "[M]  restart", "_restart", "✦  _restart", "-restart", "✦  skill:restart"].map((shown) => ["restart", "_restart", "-restart", "start"].map((name) => named(shown, name)))).toEqual([[1, 0, 0, 0], [1, 0, 0, 0], [1, 0, 0, 0], [0, 1, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [1, 0, 0, 0]]);
  const running = { folder: "/none", processes: [], session: null };
  expect(await Promise.all(["model", "Exit", "force:write", "forced", "nobodys"].map((name) => hasRow(name, running, true)))).toEqual(["own", "own", "own", null, null]);
  expect(takes(open, "exit", true)).toBeNull();
});
