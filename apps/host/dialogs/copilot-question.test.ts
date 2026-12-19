import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { copilotOtherEditor, copilotQuestion } from "./copilot-question.ts";

const recorded = (name: string): string => readFileSync(new URL(`../fixtures/${name}.txt`, import.meta.url), "utf8");
const HINT = " ↑/↓ select · enter accept · ctrl+d decline · esc cancel";
const screen = recorded("copilot-1.0.109-ask-32s");
/** The same panel with its hint drawn over `rows`, as a narrow pane wraps it. */
const wrapped = (rows: string[]) => screen.replace(HINT, rows.join("\n"));

it("reads the panel whose footer hint a narrow pane wrapped, between words or within one", () => {
  const card = copilotQuestion(screen, "call");
  expect(card?.question).toBe("Which color?");
  expect(card?.options.map(option => option.label)).toEqual(["red", "blue", "Decline", "Cancel"]);
  for (const rows of [
    [" ↑/↓ select · enter accept ·", " ctrl+d decline · esc cancel"],
    [" ↑/↓ select · enter ", "accept · ctrl+d decli", "ne · esc cancel"],
    [" ↑/↓ select · enter", " accept · ctrl+d", " decline · esc", " cancel"],
  ]) {
    expect(copilotQuestion(wrapped(rows), "call")).toEqual(card);
  }
});

it("reads no panel from a hint that is not the whole of Copilot's, one wrapped past its rows, or one with no blank row above", () => {
  expect(copilotQuestion(wrapped([" ↑/↓ select · enter accept ·", " ctrl+d decline"]), "call")).toBeNull();
  expect(copilotQuestion(wrapped([" ↑/↓ select · enter accept · ctrl+d decline · esc cancel · tab next"]), "call")).toBeNull();
  expect(copilotQuestion(wrapped([" ↑/↓ sel", "ect · ente", "r accept ·", " ctrl+d dec", "line · esc cancel"]), "call")).toBeNull();
  expect(copilotQuestion(screen.replace(`\n\n${HINT}`, `\n${HINT}`), "call")).toBeNull();
});

it("finds the Other editor under a wrapped hint", () => {
  const rule = "─".repeat(40);
  const editor = (panel: string) => panel.trimEnd().replace(" ❯ red", "   red").replace("   Other (type your answer)", " ❯ Other (type your answer below)")
    + `\n${rule}\n❯ Type your answer...\n${rule}`;
  expect(copilotOtherEditor(editor(screen))).toBe(true);
  expect(copilotOtherEditor(editor(wrapped([" ↑/↓ select · enter accept ·", " ctrl+d decline · esc cancel"])))).toBe(true);
  expect(copilotOtherEditor(editor(wrapped([" ↑/↓ select · enter ", "accept · ctrl+d decli", "ne · esc cancel"])))).toBe(true);
  expect(copilotOtherEditor(editor(wrapped([" ↑/↓ select · enter accept"])))).toBe(false);
  expect(copilotOtherEditor(screen)).toBe(false);
});
