import { stripVTControlCharacters } from "node:util";

export interface CodexSteeringContext { agent: string | null; working: boolean; screen: string }
interface SteeringIO {
  read: () => Promise<CodexSteeringContext>;
  /** Agy's process-bound native append receipt, checked after a fresh read and before alt+m. */
  accepted?: (() => Promise<boolean | "retry">) | undefined;
  /** Synchronous check that the native ledger has not changed since the last `accepted` probe (#6667). */
  logUnchanged?: (() => boolean) | undefined;
  /** presses `key`; `fresh` is asked again when herdr is reached, and a stale write is withheld */
  press: (key: string, fresh: () => boolean) => Promise<void>;
  restarting: () => void;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

const EMPTY_COMPOSER = /^[›»](?:\s+Ask Codex to do anything)?$/;
export const WORKING = /^[•◦]\s*(?:Working|Reconnecting(?:\.{3}|…)?(?: waiting for network)?)\s*\((?:\d+[hms]\s*)+•\s*esc to interrupt\)$/;
const STEERING_HINT = "Messages to be submitted after next tool call (press esc to interrupt and send immediately)";
const compact = (text: string) => text.replace(/\s/g, "");
export function lastLine<T>(lines: T[], matches: (line: T) => boolean): number {
  for (let index = lines.length - 1; index >= 0; index--) if (matches(lines[index]!)) return index;
  return -1;
}
/** The model row under the composer: the model and its effort (with `fast` after it in Fast mode), then the folder and the conversation's title. */
export const MODEL_ROW = /^\S+(?:[ \t]+\S+){0,3}[ \t]+(?:default|minimal|none|low|medium|high|xhigh|max|ultra)(?:[ \t]+[Ff]ast)?[ \t]*·/;
/** The rows under the composer: the model row, context left, warnings, and (0.162) the shortcuts hint. */
export const FOOTER = new RegExp(`${MODEL_ROW.source}|^(?:\\d+% context left\\b|⚠\\s*\\d+\\s*warnings?\\b|(?:←[^·]*·\\s*)?\\?\\s*for shortcuts\\b|[/\\\\]|[A-Za-z]:\\\\)`);

/**
 * A native steering panel in the live composer, never a hint quoted in scrollback, whose last
 * entry is `text`: the message just submitted, not one that was already waiting. Codex wraps an
 * entry over indented rows and cuts a long one with a "…" row, so the entry is compared without
 * whitespace, and as the start of `text` when it was cut.
 */
export function codexSteeringPending(screen: string, text: string, beforeEnter = false): boolean {
  // the indent is kept beside the trimmed text: Codex tells an entry from its continuation rows by it
  const rows = stripVTControlCharacters(screen).split(/\r?\n/).map((raw) => {
    const line = raw.replace(/^│/, "").replace(/\s*│\s*$/, "").trimEnd();
    return { indent: line.length - line.trimStart().length, text: line.trim() };
  }).filter((row) => row.text);
  const lines = rows.map((row) => row.text);
  const composer = lastLine(lines, (line) => beforeEnter ? /^[›»](?:\s|$)/.test(line) : EMPTY_COMPOSER.test(line));
  if (composer < 0) return false;
  const footer = lines.slice(composer + 1);
  if (footer.length > 4 || footer.some((line) => !FOOTER.test(line))) return false;
  const status = lastLine(lines.slice(0, composer), (line) => WORKING.test(line));
  if (status < 0) return false;
  const panel = rows.slice(status + 1, composer);
  const isEntry = (row: { text: string }) => /^↳\s*\S/.test(row.text);
  const first = panel.findIndex(isEntry);
  if (first < 1) return false;
  if (compact(panel.slice(0, first).map((row) => row.text).join("").replace(/^[•◦]\s*/, "")) !== compact(STEERING_HINT)) return false;
  // the steering section ends at the next header: Codex lists end-of-turn and rejected inputs under their own
  const next = panel.findIndex((row, index) => index > first && /^[•◦]/.test(row.text));
  const section = panel.slice(first, next < 0 ? panel.length : next);
  // an entry starts at the arrows' indent; a deeper arrow is the message's own text on a continuation row
  const indent = section[0]!.indent;
  const entry = section.slice(lastLine(section, (row) => row.indent === indent && isEntry(row)));
  // Codex cuts a long entry with a "…" row of its own; an ellipsis ending a text row is the message's
  const cut = entry.length > 1 && entry[entry.length - 1]!.text === "…";
  const shown = compact((cut ? entry.slice(0, -1) : entry).map((row) => row.text).join("").replace(/^↳/, ""));
  const sent = compact(text);
  if (!sent || !shown) return false;
  return cut ? sent.startsWith(shown) : shown === sent;
}

/**
 * agy queues what Enter commits during a turn as `▸ <text> (alt+m to send immediately)` right above
 * its input box, one row per message cut with "..." on a narrow pane, the hint on the last one only.
 */
export function agySteeringPending(screen: string, text: string): boolean {
  const lines = stripVTControlCharacters(screen).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const composer = lastLine(lines, (line) => /^>(?:\s|$)/.test(line));
  // the box empty between its rules: alt+m is agy's "send with the opposite Queued Messages setting", which sends a draft too
  const empty = lines[composer] === ">" && /^─+$/.test(lines[composer + 1] ?? "");
  const entry = /^▸\s*(.*?)\s*\(alt\+m to send immediately\)$/.exec(lines[composer - 2] ?? "");
  if (composer < 2 || !empty || !/^─+$/.test(lines[composer - 1]!) || !entry) return false;
  const shown = compact(entry[1]!), sent = compact(text);
  const cut = /(?:\.\.\.|…)$/.exec(shown);
  // a row cut to its dots alone could be any message
  return !!sent && (shown === sent || (cut !== null && cut.index > 0 && sent.startsWith(shown.slice(0, cut.index))));
}

// Codex's Escape ends its turn and starts one with the message (`restart`); agy's alt+m adds it to the turn at work
/**
 * local: an unconfirmed Send now, with why: `unseen` when no steering row came by the deadline (nothing pressed after Enter),
 * `target` when another agent came in front, `pending` when the pane already held the same words before Enter
 */
export class CodexSteerUnconfirmed extends Error {
  constructor(message: string, readonly reason: "unseen" | "target" | "pending") { super(message); }
}

const SEND_NOW: Record<string, { pending: (screen: string, text: string) => boolean; key: string; restart: boolean }> = {
  codex: { pending: codexSteeringPending, key: "Escape", restart: true },
  agy: { pending: agySteeringPending, key: "alt+m", restart: false },
};

/**
 * Enter can leave steering pending until a tool boundary. Only Send now may send it at once, and only for `text`.
 * `queued`: agy still works and no queued row of the message was seen to press alt+m for; Enter went in, so no resend.
 */
export async function interruptCodexSteering(explicit: boolean, text: string, submitted: CodexSteeringContext, io: SteeringIO): Promise<"unconfirmed" | "queued" | undefined> {
  const agent = submitted.agent;
  const steer = agent !== null && Object.hasOwn(SEND_NOW, agent) ? SEND_NOW[agent] : undefined;
  if (!explicit || !steer) return;
  const unconfirmed = (reason: "unseen" | "target" | "pending" = "target") => new CodexSteerUnconfirmed("Immediate delivery was not confirmed. Check the terminal before sending again.", reason);
  if (!submitted.working) {
    if (!steer.restart) return;
    // This could be Enter's own new turn or a turn that started before Enter landed. Do not interrupt it.
    const current = await io.read();
    if (current.agent !== agent) throw unconfirmed();
    return current.working ? "unconfirmed" : undefined;
  }
  const now = io.now ?? Date.now;
  const wait = io.wait ?? Bun.sleep;
  const deadline = now() + 1500;
  // The pane can already be holding identical text from its terminal, underneath our paste.
  if (agent === "codex" && codexSteeringPending(submitted.screen, text, true)) throw unconfirmed("pending");
  while (now() < deadline) {
    // The caller rechecks live identity, lease, authority and interactive prompts in this read.
    let current = await io.read();
    if (current.agent !== agent) throw unconfirmed();
    if (now() >= deadline) break;
    if (agent === "agy" && io.accepted) {
      const accepted = await io.accepted();
      if (accepted === true) return;
      if (now() >= deadline) break;
      if (accepted === "retry") {
        await wait(Math.min(50, deadline - now()));
        continue;
      }
      // The native read yielded: another client may have typed a draft or opened a prompt while
      // status and lease stayed unchanged. Only a fresh composer can authorize alt+m now.
      current = await io.read();
      if (current.agent !== agent) throw unconfirmed();
      if (now() >= deadline) break;
    }
    // A successful Enter or Escape write is enough to keep its turn gate, not a delivery receipt.
    // When a native receipt probe is active (Agy), going idle without an exact-text append is unconfirmed (#6667).
    if (!current.working) return steer.restart || io.accepted ? "unconfirmed" : undefined;
    if (steer.pending(current.screen, text)) {
      if (agent === "agy") {
        // When a synchronous ledger stat check is available, detect a late append during `io.read()`
        // without yielding for another async probe that could reopen a stale-draft window before Alt+M.
        if (io.logUnchanged) {
          if (!io.logUnchanged()) continue;
        } else if (io.accepted) {
          const accepted = await io.accepted();
          if (accepted === true) return;
          if (now() >= deadline) break;
          if (accepted === "retry") {
            await wait(Math.min(50, deadline - now()));
            continue;
          }
          // Revalidate the live composer after the second async probe so another client's draft
          // typed during that probe cannot be submitted by Alt+M.
          current = await io.read();
          if (current.agent !== agent) throw unconfirmed();
          if (now() >= deadline) break;
          if (!current.working) return "unconfirmed";
          if (!steer.pending(current.screen, text)) {
            await wait(Math.min(50, deadline - now()));
            continue;
          }
        }
      }
      if (steer.restart) io.restarting();
      // the RPC's connect is awaited: by the time herdr is written to, the deadline may have passed
      await io.press(steer.key, () => now() < deadline);
      return steer.restart ? "unconfirmed" : undefined;
    }
    // A user row in scrollback can belong to an earlier terminal send. It cannot acknowledge Enter.
    await wait(Math.min(50, deadline - now()));
  }
  // agy draws no queued row for a message it took straight away (e.g. its turn ended before the status
  // said so), and a row drawn where it is not read (its subagents' rows between it and the prompt box)
  // leaves the message in agy's own queue, held while agy waits on its background work: Enter went either
  // way, so no resend, and the send is not told as sent now
  if (!steer.restart) return "queued";
  throw unconfirmed("unseen");
}
