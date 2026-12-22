const RULE = "─".repeat(80);

/** The screen of a Claude Code that has read the bracketed paste `data`: its text stands in the input box. */
export function claudeShowing(data: string): string {
  return [RULE, `❯ ${data.slice("\u001b[200~".length, -"\u001b[201~".length)}`, RULE].join("\n");
}
