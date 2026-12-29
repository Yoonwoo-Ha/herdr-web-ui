import { expect, it } from "bun:test";
import { askedIn, chosenIn } from "./asked.ts";

const read = (labels: string[], many: boolean, answer: string): unknown => askedIn({ questions: [{ question: "Which?", multiSelect: many, options: labels.map((label) => ({ label })) }, { question: "And then?", options: ["Go on"] }] }, `Your questions have been answered: "Which?"="${answer}", "And then?"="Go on". You can now continue with these answers in mind.`)!.map(chosenIn);

it("marks the choices that were picked and no others, and loses none of somebody's own words", () => {
  const then = { labels: ["Go on"], own: "" };
  expect(read(["Yes", "Yes, and the backups", "No"], false, "Yes, and the backups")).toEqual([{ labels: ["Yes, and the backups"], own: "" }, then]);
  expect(read(["Lint", "Types", "Types, strictly"], true, "Lint, Types, strictly, and one by hand")).toEqual([{ labels: ["Lint", "Types, strictly"], own: "and one by hand" }, then]);
  expect(read(["Redis", "Postgres"], false, "Neither, Redis, Postgres, both are too heavy")).toEqual([{ labels: [], own: "Neither, Redis, Postgres, both are too heavy" }, then]);
  expect(read(["Store"], false, 'Call it "store", "cache" is taken. Leave "that"')).toEqual([{ labels: [], own: 'Call it "store", "cache" is taken. Leave "that"' }, then]);
  const codex = askedIn({ questions: [{ id: "colour", question: "Which colour?", options: [{ label: "Blue" }, { label: "Red" }] }] }, '{"answers":{"colour":{"answers":["Red","user_note: not green, Blue, or so"]}}}')!;
  expect(codex.map(chosenIn)).toEqual([{ labels: ["Red"], own: "not green, Blue, or so" }]);
  // nobody has answered
  expect(askedIn({ questions: [{ question: "Which?", options: ["A"] }] }, "The user doesn't want to proceed with this tool use.")![0]!.answer).toBeNull();
});
