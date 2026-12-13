import { expect, it } from "bun:test";
import { isPlainCodexText, submitFrame } from "./submit.ts";

it("reserves commands, mentions, skills and image paths for the Codex terminal", () => {
  for (const text of ["!pwd", "/plan", "See\n@file", "Use $review", "see /tmp/file", 'attach "a.JPEG"', "run ./image.png"]) {
    expect(isPlainCodexText(text)).toBe(false);
  }
  for (const text of ["Review the changes", "a@b.org", "https://example.org", "try file.png_backup"]) {
    expect(isPlainCodexText(text)).toBe(true);
  }
});

it("keeps the draft key and selected session together on an immediate send", () => {
  const options = { agentOnly: true, commandKey: "draft", expectedTarget: "selection" };
  expect(submitFrame(1, "p", "review", options)).toMatchObject({
    command_key: "draft", expected_target: "selection", agent_only: true,
  });
});
