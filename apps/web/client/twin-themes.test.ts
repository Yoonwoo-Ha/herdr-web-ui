import { expect, it } from "bun:test";
import { alongWith } from "./twin-themes.ts";

it("gives the other side the twin of a theme, but not in place of one that somebody chose there", () => {
  expect(alongWith("tokyo-night", "dark", "codex", "codex")).toBe("tokyo-night-day");
  expect(alongWith("catppuccin-latte", "light", "tokyo-night-day", "tokyo-night")).toBe("catppuccin");
  expect(alongWith("tokyo-night", "dark", "codex", "charcoal")).toBeUndefined();
  expect(alongWith("charcoal", "dark", "codex", "codex")).toBeUndefined();
});
