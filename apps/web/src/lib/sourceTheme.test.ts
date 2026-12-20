import { expect, test } from "bun:test";
import { resolveTheme } from "@pierre/diffs";
import { HIGHLIGHTER_OPTIONS, SOURCE_THEME } from "./sourceTheme.ts";

test("the source theme resolves to the app's colour variables and its heading rule", async () => {
  const theme = await resolveTheme(SOURCE_THEME, HIGHLIGHTER_OPTIONS.preferredHighlighter);
  const zed = theme.zed;
  const prefix = typeof zed?.cssVariables === "object" ? zed.cssVariables.prefix ?? "--hls-" : "--hls-";
  const title = zed?.style.syntax?.["title"];
  const listMarker = zed?.style.syntax?.["punctuation.list_marker"];
  const heading = typeof title === "string" ? `var(${prefix}${title})` : undefined;
  const list = typeof listMarker === "string" ? `var(${prefix}${listMarker})` : undefined;
  expect({ fg: theme.fg, bg: theme.bg, heading, list }).toEqual({
    fg: "var(--herdr-code-foreground)",
    bg: "var(--herdr-code-background)",
    heading: "var(--herdr-code-token-link)",
    list: "var(--herdr-code-token-link)",
  });
});
