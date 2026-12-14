/**
 * The tip Codex draws under a finished reply, from Codex 0.174 on (#5564), and the one rule every reading of a pane's
 * screen follows with it: read the screen as read; only where that ties the pane to no conversation, read it once more as
 * Codex would have drawn it without the tip. Where the first reading binds, the tip changes nothing.
 */
import { CODEX_TURN_FOOTER, HINT_ROW, HOOK_ROW, answersOf, endedOn, idleTurnFooter, normalizeDisplay, turnsOf, type Candidate } from "../codex-screen-match.ts";

/**
 * The screen as Codex would draw it without its tip: a "  └ Tip: " row right below the reply's last row, the rows it
 * wraps onto four spaces in, then the blank row above the turn footer. Its text rotates and names keys the user can
 * rebind, so only that shape tells it. Null for none there. `quoted`: a hook's message or a turn footer stands in the
 * last reply or its prompt, which Codex draws in neither, so the turn's bounds are not sure (the prompt read as
 * footedAnswer reads it, where a footer-shaped row ends nothing).
 */
export function withoutCodexTip(screen: string): { screen: string; tip: string; quoted: boolean } | null {
  if (!screen.includes("  └ Tip: ")) return null;
  const lines = screen.split("\n");
  let composer = -1;
  for (let at = lines.length - 1; at >= 0; at--) if (/^[›»]/.test(lines[at]!)) { composer = at; break; }
  const footer = idleTurnFooter(lines.map((line, at) => composer >= 0 && at > composer && HINT_ROW.test(line) ? "" : line.replace(/\r$/, "")));
  if (footer === null) return null;
  let tip = footer - 2;
  while (tip > 0 && /^ {4}\S/.test(lines[tip]!)) tip--;
  if (tip < 1 || !/^ {2}└ Tip: \S/.test(lines[tip]!) || lines[tip - 1]!.trim() === "") return null;
  const quotedRow = (row: string) => HOOK_ROW.test(row) || CODEX_TURN_FOOTER.test(row);
  let start = tip, quoted = false;
  while (!quoted && --start >= 0 && /^(?:\s|$)/.test(lines[start]!)) quoted = quotedRow(lines[start]!);
  if (!quoted && start >= 0 && lines[start]!.startsWith("• ")) {
    let prompt = start - 1;
    while (prompt >= 0 && !lines[prompt]!.startsWith("›")) prompt--;
    for (let row = prompt + 1; !quoted && prompt >= 0 && row < start && /^(?:\s|$)/.test(lines[row]!); row++) quoted = quotedRow(lines[row]!);
  }
  return { screen: [...lines.slice(0, tip), ...lines.slice(footer - 1)].join("\n"), tip: lines.slice(tip, footer - 1).join("\n").replace(/^ {2}└ Tip:/, ""), quoted };
}

/**
 * The screen without its tip (withoutCodexTip), for a reading only where the one with it found no conversation, and only
 * while that is safe: no quoted hook or footer row in the turn, and none of the conversations it may show ended on a
 * reply that holds the tip's words, which would be no tip but the end of its reply.
 */
export function tipStripped(screen: string, candidates: readonly Candidate[]): string | null {
  const found = withoutCodexTip(screen);
  if (found === null || found.quoted) return null;
  const tip = normalizeDisplay(found.tip);
  const quotes = (answer: string | null | undefined) => answer != null && normalizeDisplay(answer).includes(tip);
  return tip === "" || candidates.some((candidate) => quotes(endedOn(candidate)) || quotes(answersOf(turnsOf(candidate)).at(-1))) ? null : found.screen;
}

/**
 * tipStripped, weighed against every conversation the screen may show: the candidates and the threads Codex has loaded
 * (`loaded`, null where they cannot be listed; `tail` reads one). Null where those cannot all be read.
 */
export async function tipStrippedFor(screen: string, candidates: readonly Candidate[], loaded: () => Promise<Iterable<string> | null>, tail: (path: string) => string): Promise<string | null> {
  if (withoutCodexTip(screen) === null) return null;
  const paths = await loaded().catch(() => null);
  if (paths === null) return null;
  const others = [...paths].filter((path) => !candidates.some((candidate) => candidate.path === path)).flatMap((path) => {
    try { return [{ path, text: tail(path) }]; } catch { return [null]; }
  });
  return others.includes(null) ? null : tipStripped(screen, [...candidates, ...others.filter((other): other is Candidate => other !== null)]);
}

/** `read` of the screen as read, or, only where that finds none, of the screen without its tip (`tipless`, null for none). */
export async function orWithoutTip<Found>(screen: string, read: (text: string) => Found | null, tipless: (screen: string) => Promise<string | null> | string | null): Promise<Found | null> {
  const found = read(screen);
  if (found !== null) return found;
  const stripped = await tipless(screen);
  return stripped === null ? null : read(stripped);
}

/**
 * The pane's screen for one reading of it, and how every later read of the pane is seen in that reading: as read, or
 * (`tipless`) without the tip, from `stripped`. Null where the tip-less reading may not run.
 */
export async function tipView<Read extends { text: string }>(tipless: boolean, asRead: Read | null, stripped: (text: string) => Promise<string | null>):
  Promise<{ screen: Read | null; view: (text: string) => string } | null> {
  if (!tipless) return { screen: asRead, view: (text) => text };
  const text = asRead === null ? null : await stripped(asRead.text);
  return asRead === null || text === null ? null : { screen: { ...asRead, text }, view: (now) => withoutCodexTip(now)?.screen ?? now };
}

/** A pane's reading that runs once more without the tip only where the first, which says whether it saw one, found none. */
export async function retriedWithoutTip<Found>(reading: (tipless: boolean, seen: { tipped: boolean }) => Promise<Found | null>): Promise<Found | null> {
  const seen = { tipped: false };
  return await reading(false, seen) ?? (seen.tipped ? await reading(true, seen) : null);
}
