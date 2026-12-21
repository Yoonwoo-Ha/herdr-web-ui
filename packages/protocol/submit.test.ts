import { expect, it } from "bun:test";
import { isPlainCodexText, submitFrame } from "./submit.ts";

it("reserves commands, mentions, skills and image paths for the Codex terminal", () => {
  for (const text of ["!pwd", "/plan", "/review /tmp/file", "See\n@file", "Use $review", 'attach "a.JPEG"', "run ./image.png",
    '"a b.JPEG"', "./image.png", "/tmp/a.png", "@/tmp/image.png describe this"]) {
    expect(isPlainCodexText(text)).toBe(false);
  }
  for (const text of ["Review the changes", "a@b.org", "https://example.org", "try file.png_backup",
    "see /tmp/file", "/tmp/project/task.md", "Document /plan and !pwd", "Read\n/status", "Compare image.png with the reference"]) {
    expect(isPlainCodexText(text)).toBe(true);
  }
});

it.each(["/tmp/shot.jfif", "/tmp/shot.apng", "/tmp/shot.ICO"])("preserves a Codex image paste of %s", path => {
  expect(isPlainCodexText(path)).toBe(false);
});

it("keeps the draft key and selected session together on an immediate send", () => {
  const options = { agentOnly: true, commandKey: "draft", expectedTarget: "selection" };
  expect(submitFrame(1, "p", "review", options)).toMatchObject({
    command_key: "draft", expected_target: "selection", agent_only: true,
  });
});
