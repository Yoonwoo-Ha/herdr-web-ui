/** Words of a terminal as they stand in a message: under the name of their pane, which begins no command, and in a fence that nothing among them closes. "" where there are none. */
export function quoted(name: string, text: string): string {
  const lines = text.replaceAll("\r\n", "\n").replace(/^\n+|\n+$/g, "");
  if (!lines.trim()) return "";
  const fence = "`".repeat(Math.max(3, ...[...lines.matchAll(/`{3,}/g)].map(([run]) => run.length + 1)));
  return `${name.replace(/\s+/g, " ").replace(/^[\s/!]+/, "").trim()}:\n${fence}\n${lines}\n${fence}\n`;
}
