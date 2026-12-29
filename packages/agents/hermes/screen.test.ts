import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { input, press, question, stop } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/${name}`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string): Choice => ({ options: [], text });

it("answers with the number of a row, and hands ticks in with Enter", () => {
  expect(press(recorded("0.23.6-approval.txt"), option("4"))).toMatchObject({ key: "4", last: true });
  expect(press(recorded("0.21.5-confirm.ansi"), option("3"))).toMatchObject({ key: "3", last: true });
  expect(press(recorded("0.21.5-question.ansi"), option("2"))).toMatchObject({ key: "2", last: true });
  expect(press(recorded("0.21.5-several-56.ansi"), option("1", "2"))).toMatchObject({ key: "2" });
  expect(press(recorded("0.21.5-several-56.ansi"), option("1", "3"))).toMatchObject({ key: "enter", last: true });
  // on the last row Enter would open the line for own words
  const last = Bun.stripANSI(recorded("0.21.5-several-56.ansi")).replace("❯ [x] 1.", "  [x] 1.").replace("  [ ] 4.", "❯ [ ] 4.");
  expect(press(last, option("1", "3"))).toMatchObject({ key: "up" });
});

it("writes own words where Hermes waits for them, and hands in what stands there", () => {
  const empty = recorded("0.21.5-own-56.ansi"), written = recorded("0.21.5-own-written-56.ansi");
  expect(press(recorded("0.21.5-question.ansi"), own("by sea"))).toMatchObject({ key: "3" });
  expect(press(empty, own("by sea"))).toMatchObject({ text: "by sea" });
  expect(press(Bun.stripANSI(empty), own("by sea"))).toMatchObject({ text: "by sea" });
  expect(press(written, own("by sea, then on foot over the hill and through the long tunnel to the shop"))).toMatchObject({ key: "enter", last: true });
  expect(press(written, own("by sea"))).toBeNull();
});

it("gives no number while somebody's words stand on the line, which would answer first", () => {
  const screen = Bun.stripANSI(recorded("0.21.5-confirm.ansi"));
  expect(question(screen.replace("type 1/2/3, or use ↑/↓ then Enter", "2"))).toBeNull();
});

it("tells a draft from what Hermes proposes by its slant alone", () => {
  const screen = recorded("0.23.6-idle-49.ansi");
  expect(input(screen)).toBe("empty");
  expect(input(screen.replaceAll("\x1b[3m", ""))).toBe("draft");
});

it("stops Hermes only while it works, as the key quits it at rest", () => {
  expect(["0.21.5-working-56.ansi", "0.23.6-working.ansi"].map((name) => stop(recorded(name)))).toEqual(["ctrl+c", "ctrl+c"]);
  const others = ["0.21.5-idle.ansi", "0.23.6-idle-49.ansi", "0.21.5-draft-56.ansi", "0.23.6-working-draft.ansi", "0.21.5-confirm.ansi", "0.21.5-model.ansi"];
  expect(others.filter((name) => stop(recorded(name)))).toEqual([]);
});
