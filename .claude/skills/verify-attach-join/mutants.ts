export const registryFile = "apps/host/core/terminals.ts";
export const processFile = "apps/host/core/terminal-process.ts";

export const mutations = {
  "broken-late-flush": [registryFile, "attachment.clients.add(client);", "attachment.clients.add(client); attachment.history?.flush();"],
  "broken-no-recovering": [registryFile, "if (!alreadyAttached && attachment.recovering)", "if (false && attachment.recovering)"],
  "broken-no-repaint": [registryFile, "requestRepaint(message.pane_id);", "void 0;"],
  "broken-hc-tail": [registryFile, "(attachment.replay.truncated || attachment.resizes || changesGrid)", "false"],
  "broken-two-spawns": [registryFile, "if (pending) return pending;", ""],
  "broken-placeholder": [processFile, "attachments.delete(paneId);", ""],
  "broken-observer-grid": [processFile, "const spawnCols = forObserver || mirrored", "const spawnCols = mirrored"],
  "broken-keep-size": [registryFile, 'const drives = connectionOf(client).mode === "interact" && !claim.keepSize;', 'const drives = connectionOf(client).mode === "interact";'],
} as const;
export type Mutation = keyof typeof mutations;

function once(text: string, before: string, after: string): string {
  if (text.split(before).length !== 2) throw new Error(`mutation site must occur once: ${before}`);
  return text.replace(before, () => after);
}

export function variant(file: string, text: string, mutation?: Mutation): string {
  if (!mutation) return text;
  const [owner, before, after] = mutations[mutation];
  if (owner !== file) return text;
  if (mutation === "broken-late-flush") {
    text = once(text, "attachment.history?.flush();\n      }\n      if (connectionOf(client).closing", "}\n      if (connectionOf(client).closing");
  }
  return once(text, before, after);
}
