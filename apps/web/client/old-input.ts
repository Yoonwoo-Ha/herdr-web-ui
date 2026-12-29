import { looksLikeKey } from "../../../packages/terminal/index.ts";
import { recall, remember } from "./remember.ts";

const parsed = (raw: string): Record<string, unknown> => { try { return Object(JSON.parse(raw)); } catch { return {}; } };
/** Input held for a terminal, from before such a record said that no password can be in it. */
const unchecked = (raw: unknown): boolean => parsed(String(raw))["v"] !== 2;

/**
 * Takes from this device what an earlier release kept and no page may show or keep: a terminal's line that looks like a key, and held input that may be a password.
 * `names` are of what may hold such. Not only at a start: a tab still open on such a release writes it at any time (drafts.ts).
 */
export function forgetOldInput(names: readonly string[]): void {
  for (const name of names) {
    const raw = recall(name) ?? "", place = /^ovis:([^:]*)/.exec(name)![1];
    if (place === "pane-carried") {
      const all = Object.entries(parsed(raw)), left = all.filter(([held, text]) => !held.startsWith("ovis:terminal-draft:") || !unchecked(text));
      if (left.length < all.length || left.length === 0) remember(name, left.length === 0 ? null : JSON.stringify(Object.fromEntries(left)));
      continue;
    }
    const { kind, text } = place === "unsent" ? parsed(raw) : { kind: place === "terminal-line" ? "line" : "held", text: raw };
    if (kind === "held" ? unchecked(raw) : kind === "line" && looksLikeKey(String(text))) remember(name, null);
  }
}
