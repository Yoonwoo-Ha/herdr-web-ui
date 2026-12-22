import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import { inputRowState, screenFromAnsi } from "../../../packages/protocol/input-row.ts";
import { openCodeBounds, openCodeEditor } from "../../../packages/protocol/opencode-input.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { checkQueueEditor, type QueueAgent } from "../../../packages/protocol/submit.ts";
import { openCodeFlagVersion, openCodeInstalledVersion } from "../agents/opencode/opencode-service.ts";
import { opencodeSessionOnScreen } from "../agents/opencode/opencode.ts";
import { isCustomAgyStatusRow } from "../dialogs/agy.ts";
import { codexColumnsOf } from "../dialogs/codex-side-chat.ts";
import { hermesInputLine } from "../dialogs/hermes.ts";
import { ompComposerPromptRow } from "../dialogs/omp.ts";
import { findLastIndex } from "../dialogs/shared.ts";
import { grokQueue } from "./grok-queue.ts";
import type { PendingContextRead } from "./pending-dispatch.ts";

const rule = /^─{10,}$/u;
/** Copilot's row under its box in a turn: a pulse, the work in words of its own or the model's (cut in a narrow pane), and the key that ends it. */
const COPILOT_BUSY = /(?:^\s*|· )[◎◉●○] (?:\S.* )?ctrl\+c interrupt\b/u;
const COPILOT_PULSE = /(?:^\s*|· )[◎◉●○] /u;
const COPILOT_IDLE = /^\s*(?:← open sidebar · )?(?:Interactive|Plan|Autopilot(?: \(limited\))?)(?: ·| {2,}|$)|\bInteractive\b.*\/ commands/u;
const COPILOT_SHELL = /^\s*(?:← open sidebar · )?Shell(?: ·| {2,}|$)/u;
const AGY_STATUS = /^(?:esc to cancel|\? for shortcuts|Press up to edit queued messages)\b/iu;

function promptBetweenRules(rows: string[], mark: "❯" | ">"): string | null {
  const bottom = rows.length - 2;
  if (!rule.test(rows[bottom] ?? "")) return null;
  const top = findLastIndex(rows, (line, i) => i < bottom && rule.test(line));
  if (top < 0 || !rows[top + 1]?.trimStart().startsWith(mark)) return null;
  return rows.slice(top + 1, bottom).join("\n").trim().slice(1).trim();
}

/**
 * The rows of Copilot's box right over the last row. It draws a frame with a bar where it knows the terminal's background
 * colour, and two rules with a `❯` elsewhere (recorded: 1.0.109); search fields and forms have the same frames, so what
 * box it is, only the row under it says.
 */
function copilotBox(rows: string[]): string[] | null {
  const bottom = rows.length - 2;
  if (!/^╹▀{10,}$/u.test(rows[bottom] ?? "")) {
    const text = promptBetweenRules(rows, "❯");
    return text === null ? null : text.split("\n");
  }
  const top = findLastIndex(rows, (line, i) => i < bottom && !line.startsWith("┃"));
  return top >= 0 && top < bottom - 1 && /^╻▄{10,}$/u.test(rows[top]!) ? rows.slice(top + 1, bottom).map(line => line.slice(1)) : null;
}

/**
 * What the row under Copilot's box says. Its mode stands before the pulse of a turn too, so the pulse is asked first.
 * `shell`: what stands in the box runs as a command. A narrow pane drops the mode in a turn: there only the hint in an
 * empty box, or its `!` between the rules, tells, and a shell opened right before our paste is not seen.
 */
function copilotFooter(row: string): "shell" | "working" | "idle" | null {
  if (COPILOT_SHELL.test(row)) return "shell";
  if (COPILOT_PULSE.test(row)) return COPILOT_BUSY.test(row) ? "working" : null;
  return COPILOT_IDLE.test(row) ? "idle" : null;
}

/** herdr can report idle while Copilot offers to enqueue the pasted message. */
export function copilotAfterPaste(screen: string): "idle" | "working" | "waiting" | null {
  const rows = screen.trimEnd().split(/\r?\n/u).map(line => line.trimEnd());
  const state = copilotFooter(rows.at(-1) ?? "");
  if (state !== "working") return state === "idle" ? "idle" : null;
  const text = copilotBox(rows)?.join("").trim();
  if (text === "") return "waiting";
  return text && /\bctrl\+(?:enter|q) enqueue\b/iu.test(rows.at(-1)!) ? "working" : null;
}

export function queuePane(pane: HerdrPane, agent: string | null, screen: string): HerdrPane {
  if (!isAgentAtRest(pane.agent_status)) return pane;
  return queueEditorWorking(agent, screen) ? { ...pane, agent_status: "working" } : pane;
}

function queueEditorWorking(agent: string | null, screen: string): boolean {
  if (!checkQueueEditor(agent)) return false;
  const rows = screen.trimEnd().split(/\r?\n/u);
  if (agent === "copilot") return COPILOT_BUSY.test(rows.at(-1) ?? "");
  if (agent === "hermes") return /^☤ /u.test(rows[hermesInputLine(rows)] ?? "");
  const editor = findLastIndex(rows, row => /^╰─(?: |$)/u.test(row));
  return editor >= 2 && /^\s*⎋ \S/u.test(rows[editor - 2]!) && /^\s*[\u2801-\u28ff] \S+ > .+▶/u.test(rows[editor - 1]!);
}

export function nativeQueueInput(agent: QueueAgent, context: PendingContextRead, openCodeStateDir?: string): "ready" | "enter" | "draft" | "unknown" {
  const { pane, screen } = context;
  if (agent === "claude" || agent === "codex") return "ready";
  const rows = screen.trimEnd().split(/\r?\n/u).map(line => line.trimEnd());
  if (agent === "agy" && AGY_STATUS.test(rows.at(-2)?.trim() ?? "") && isCustomAgyStatusRow(rows.at(-1) ?? "")) rows.pop();
  const last = rows.at(-1)?.trim() ?? "";
  switch (agent) {
    case "pi": {
      const lower = findLastIndex(rows, line => rule.test(line));
      if (lower >= 2 && rows.length - lower <= 4 && /^── [\u2800-\u28FF] .+ ─+$/u.test(rows[lower - 2]!)) {
        return rows[lower - 1] === "" ? "ready" : "draft";
      }
      return inputRowState("pi", screenFromAnsi(screen)) === "ready" ? "ready" : "unknown";
    }
    case "omp":
      if (ompComposerPromptRow(rows.map(line => line.trim()), rows) !== null) return "ready";
      return /^ ?π > .*▶/u.test(rows.at(-2) ?? "") && /^╰─ +⇧⇥ to change thinking effort$/u.test(last) ? "ready" : "unknown";
    case "hermes": {
      const prompt = rows[hermesInputLine(rows)] ?? "";
      if (/^☤ (?:❯ )?type to queue a message for after this turn$/iu.test(prompt)) return "enter";
      return /^☤ (?:❯ )?type to (?:redirect|steer) this turn · Tab queues\b/iu.test(prompt) ? "ready" : "unknown";
    }
    case "gemini": {
      const prompt = findLastIndex(rows, line => /^\s*>(?: |$)/u.test(line));
      if (prompt < 1 || rows.length - prompt > 5) return "unknown";
      const framed = /^▄{10,}$/u.test(rows[prompt - 1]!) && /^▀{10,}$/u.test(rows[prompt + 1] ?? "");
      if (!framed && !rows.slice(prompt + 1).some(line => /\bworkspace .*\/model/u.test(line))) return "unknown";
      return /^\s*>(?:\s+Type your message(?: or @path\/to\/file)?)?$/u.test(rows[prompt]!) ? "ready" : "draft";
    }
    case "grok": {
      const queue = grokQueue(screen);
      if (!queue) return "unknown";
      if (queue.mode === "minimal") {
        if (rows.at(-2)?.startsWith("❯ ")) return "draft";
        return queue.responding && rows.at(-2) === "❯" ? "ready" : "unknown";
      }
      const state = inputRowState("grok", screenFromAnsi(screen));
      return state === "ready" || state === "draft" ? state : "unknown";
    }
    case "copilot": {
      const state = copilotFooter(last);
      if (state === "shell") return "draft";
      const text = state === null ? undefined : copilotBox(rows)?.join("").trim();
      return text === undefined ? "unknown" : text ? "draft" : "ready";
    }
    case "agy": {
      const text = AGY_STATUS.test(last) ? promptBetweenRules(rows, ">") : null;
      return text === null ? "unknown" : text ? "draft" : "ready";
    }
    case "opencode": {
      const editor = openCodeEditor(rows);
      if (!editor?.model.includes(" · ") || !/\bctrl\+p commands\b/u.test(last)) return "unknown";
      if (editor.state !== "empty") return "draft";
      const argv = context.processes?.foreground_processes?.find(entry => entry.pid === context.identity.processPid)?.argv;
      const v2 = openCodeFlagVersion(argv) === "2" || openCodeInstalledVersion(openCodeStateDir)?.startsWith("2.");
      return v2 && opencodeSessionOnScreen(pane) !== null && /\besc interrupt\b/u.test(last) ? "ready" : "unknown";
    }
  }
}

/** An agent's own input box on a live screen: its text rows, and whether the box can hold more than these last rows. */
type DrawnBox = { rows: string[]; cut: boolean };

/** Pi's box: a rule, or its working row, over the text (with the rows out of sight counted in it), and a rule under it. */
const PI_BOX_TOP = /^(?:── [\u2800-\u28ff] .+ ─+|─{10,}|─+ ↑ \d+ more ─+)$/u;
const PI_BOX_CUT = / ↑ \d+ more ─+$/u;
const OMP_BOX_TOP = /^ ?(?:π|[\u2800-\u28ff] \S+) > .+▶/u;
const OMP_EMPTY_HINT = /^\s*⇧⇥ to change thinking effort$/u;
/** omp, OpenCode and Copilot show the end of a tall box with no sign of the rows above it; a lower box shows all its text. */
const TALL_BOX_ROWS = 4;

/** Codex's prompt mark (`»` at Ultra effort, `!` for a shell command), and its sign for rows out of sight above the box. */
const CODEX_BOX_TOP = /^[›»!](?: |$)/u;
const CODEX_BOX_CUT = /\s*↑$/u;
/** What Codex draws in an empty box, without its blanks. */
const CODEX_HINTS: ReadonlySet<string> = new Set(["AskCodextodoanything", "Askafollow-upquestion"]);
/**
 * The last row of the screen while the box is empty, and only then: a draft takes these words away, one of blanks too
 * (recorded: 0.164 to 0.179). So it knows a hint in other words, or cut off by a narrow pane, with no colours to go by.
 * Not for a shell command, whose label may share the row, nor with nothing under the box: the last row is then the box's.
 */
const CODEX_EMPTY_ROW = /^ {2}(?:← for agents|\? for s)/u;

/**
 * The box of each agent that queues with a key of its own, in the style it draws by default (recorded: Pi 1.4.0, omp
 * 18.14.0, OpenCode 2.2.2, Copilot 1.0.109 in both frames). None: another style, or something drawn over the box or under
 * it. Several: a row of the text can look like the box's own edge, so every such row counts as one.
 */
const QUEUE_BOXES: Readonly<Record<string, (rows: string[]) => DrawnBox[]>> = {
  pi: (rows) => {
    const lower = findLastIndex(rows, line => rule.test(line));
    if (rows.length - lower > 4) return [];
    return rows.slice(0, Math.max(lower, 0)).flatMap((line, top) => PI_BOX_TOP.test(line) ? [{ rows: rows.slice(top + 1, lower), cut: PI_BOX_CUT.test(line) }] : []);
  },
  omp: (rows) => {
    const prompt = findLastIndex(rows, line => /^╰─(?: |$)/u.test(line));
    if (prompt < 1 || !OMP_BOX_TOP.test(rows[prompt - 1]!)) return [];
    const text = [rows[prompt]!.slice(2), ...rows.slice(prompt + 1)];
    return [{ rows: text.length === 1 && OMP_EMPTY_HINT.test(text[0]!) ? [] : text, cut: text.length >= TALL_BOX_ROWS }];
  },
  opencode: (rows) => {
    const box = openCodeBounds(rows);
    // under the box is one row, its status
    if (!box || rows.length - box.end > 2) return [];
    const text = rows.slice(box.start, box.end - 2).map(row => row.replace(/^\s*┃/u, ""));
    return [{ rows: text, cut: text.filter(row => row !== "").length >= TALL_BOX_ROWS }];
  },
  copilot: (rows) => {
    const lower = rows.length - 2;
    if (!rule.test(rows[lower] ?? "")) {
      const text = copilotBox(rows);
      return text === null ? [] : [{ rows: text, cut: text.length >= TALL_BOX_ROWS }];
    }
    return rows.slice(0, lower).flatMap((line, top) => rule.test(line) && rows[top + 1]!.trimStart().startsWith("❯")
      ? [{ rows: [rows[top + 1]!.trimStart().slice(1), ...rows.slice(top + 2, lower)], cut: lower - top > TALL_BOX_ROWS }] : []);
  },
};

/** Those, and the box of an agent that takes a paste as keys (keyed-paste.ts; Codex 0.179.0, recorded on Windows). */
const ALL_BOXES: typeof QUEUE_BOXES = {
  ...QUEUE_BOXES,
  codex: (screen) => {
    // the main one where a Side Chat has another beside it
    const rows = codexColumnsOf(screen.join("\n")).main.trimEnd().split("\n");
    const top = findLastIndex(rows, line => CODEX_BOX_TOP.test(line));
    if (top < 0) return [];
    const text = [rows[top]!.replace(/^[›»]/u, ""), ...rows.slice(top + 1)];
    // under the box is a blank row or a rule, then the status line; a low pane, or one without that line, has neither
    const under = findLastIndex(text, (line, i) => i > 0 && (line === "" || rule.test(line)));
    const boxes = under < 0 ? [text] : [text.slice(0, under), text];
    const saysEmpty = under === 1 && !rows[top]!.startsWith("!") && CODEX_EMPTY_ROW.test(text.at(-1)!);
    if (saysEmpty || CODEX_HINTS.has(inkOf(boxes[0]!.join("")))) return [{ rows: [], cut: false }];
    return boxes.flatMap((box) => CODEX_BOX_CUT.test(box[0]!)
      ? [{ rows: box, cut: false }, { rows: [box[0]!.replace(CODEX_BOX_CUT, ""), ...box.slice(1)], cut: true }] : [{ rows: box, cut: false }]);
  },
};

const queueBoxes = (agent: string | null, screen: string, boxes = ALL_BOXES): DrawnBox[] =>
  (agent !== null && Object.hasOwn(boxes, agent) ? boxes[agent] : undefined)?.(screen.trimEnd().split(/\r?\n/u).map(line => line.trimEnd())) ?? [];

const rowCount = (text: string): number => text.split("\n").length;
const lineFeeds = (text: string): string => text.replace(/\r\n?/gu, "\n");
/** What an agent keeps of a pasted text; `tab` is what a tab becomes. */
const typedPart = (text: string, tab: string): string => lineFeeds(text).replace(/\t/gu, tab).replace(/[^\n\P{Cc}\x7f-\x9f]/gu, "");
const PICTURE_PATH = /^\S[^\n]*\.(?:png|jpe?g|gif|webp|bmp|tiff?|ico|avif|heic|heif)["']?$/iu;
/**
 * The sign each agent draws for a paste too long to show, were the paste `sent`. The number in the sign has to be the
 * agent's own count of our text: another client's paste of another length is not ours. omp has a sign without a count,
 * its icon and `#1` (18.14.0 draws that one; the other is in its text), and so has Codex for a message that is the path of
 * a picture alone: a paste put in the place of ours is not seen there, nor is one of our own length in the others. Read
 * from the code of Pi 1.4.0, omp 18.14.0, OpenCode 2.2.2, Copilot 1.0.109 and Codex 0.179.0, and checked against what
 * they draw.
 */
const PASTE_SIGNS: Readonly<Record<string, (sent: string) => RegExp>> = {
  pi: (sent) => {
    const kept = typedPart(sent, "    "), lines = rowCount(kept);
    return new RegExp(`^\\[paste #\\d+ ${lines > 10 ? `\\+${lines} lines` : `${kept.length} chars`}\\]$`, "u");
  },
  omp: (sent) => {
    const kept = typedPart(sent.normalize("NFC"), "   "), lines = rowCount(kept);
    return new RegExp(`^(?:(?:📄|[\\ue000-\\uf8ff]|[\\u{f0000}-\\u{ffffd}]) ?#\\d+|\\[Paste #\\d+, ${lines > 10 ? `\\+${lines} lines` : `${kept.length} chars`}\\])$`, "u");
  },
  opencode: (sent) => new RegExp(`^\\[Pasted ~${rowCount(lineFeeds(sent).trim())} lines\\]$`, "u"),
  copilot: (sent) => {
    const kept = typedPart(sent.replace(/[\u0085\u2028\u2029]/gu, "\n"), "    ").replace(/[\x7f-\x9f]/gu, "");
    // over 20 KB it goes to a file, and the sign has its size
    return new RegExp(`^\\[(?:Paste #\\d+ - ${rowCount(kept.replace(/\n$/u, ""))} lines|Saved pasted content to workspace \\(${(Buffer.byteLength(kept) / 1024).toFixed(1).replace(".", "\\.")} KB\\) id=\\d+)\\]$`, "u");
  },
  codex: (sent) => {
    const characters = Array.from(lineFeeds(sent)).length;
    // numbered when the box has another one of that length
    if (characters > 1000) return new RegExp(`^\\[Pasted Content ${characters} chars\\](?: #\\d+)?$`, "u");
    return PICTURE_PATH.test(sent.trim()) ? /^\[Image #\d+\]$/u : /(?!)/u;
  },
};
/** A sign's rows as one line, without what only changes how a character looks. */
const signOf = (rows: string[]): string => rows.join(" ").replace(/[\ufe0e\ufe0f]/gu, "").replace(/\s+/gu, " ").trim();
/** Compared without blanks: where an agent breaks its rows and what it draws for a tab are its own. */
const inkOf = (text: string): string => text.normalize("NFC").replace(/[\s\p{Cc}\p{Cf}\ufe0e\ufe0f]/gu, "");

/** Of an agent that queues with a key of its own where it takes a paste: the look before that key asks for the box this found. */
export const queueBoxEmpty = (agent: string | null, screen: string): boolean =>
  queueBoxes(agent, screen, QUEUE_BOXES).some(({ rows }) => inkOf(rows.join("")) === "");

/** Whether the box shows the hint its agent draws in an empty one, and nothing else. */
export const boxShowsHint = (agent: string | null, screen: string): boolean => queueBoxes(agent, screen)[0]?.rows.length === 0;

/**
 * Whether the box holds `sent`, our paste, and nothing else. Of a box taller than its room only the last rows show: a
 * change above them is not seen, one at its end is.
 */
export function queueBoxHolds(agent: string | null, screen: string, sent: string): boolean {
  const ours = inkOf(sent);
  return queueBoxes(agent, screen).some(({ rows, cut }) => {
    const shown = inkOf(rows.join(""));
    return shown === ours || PASTE_SIGNS[agent!]!(sent).test(signOf(rows)) || (cut && shown !== "" && ours.endsWith(shown));
  });
}

const inkIn = (box: DrawnBox | undefined): string => inkOf(box?.rows.join("") ?? "");

/**
 * Whether the box ends with `sent`, typed behind what it held on the screen `before`. One that shows what it did before does
 * not: a draft may end with the same words. The rows under the box are left out: a status line may end with a short text too.
 */
export function queueBoxEnds(agent: string | null, before: string, screen: string, sent: string): boolean {
  const ours = inkOf(sent), was = queueBoxes(agent, before), boxes = queueBoxes(agent, screen);
  return boxes.filter(({ rows }) => rows.length === boxes[0]!.rows.length).some((box) => {
    const shown = inkIn(box), sign = signOf(box.rows);
    // the same reading of the box from before: with the sign of its hidden rows, or without
    if (shown === inkIn(was.find(({ cut }) => cut === box.cut) ?? was[0])) return false;
    return shown.endsWith(ours) || (box.cut && shown !== "" && ours.endsWith(shown)) || PASTE_SIGNS[agent!]!(sent).test(sign.slice(sign.lastIndexOf("[")));
  });
}

/** Whether the box holds what it did on the screen `before` with `sent` behind it, or `sent` alone, and nothing else. */
export const queueBoxAdds = (agent: string | null, before: string, screen: string, sent: string): boolean =>
  queueBoxHolds(agent, screen, sent) || queueBoxes(agent, before).some((box) => queueBoxHolds(agent, screen, inkIn(box) + sent));

/** Whether the box hides rows over the ones it shows. It holds a text then: an empty one has one row. */
export const queueBoxCut = (agent: string | null, screen: string): boolean => queueBoxes(agent, screen).some(({ cut }) => cut);

/**
 * Whether the box still starts with all it held on the screen `held`, right before the Enter. One that shows what it did
 * `before` our text came does not: that is the hint of an empty box, which may start with the same letters.
 */
export function queueBoxKeeps(agent: string | null, before: string, held: string, screen: string): boolean {
  const [first, had, now] = [before, held, screen].map((text) => inkIn(queueBoxes(agent, text)[0])) as [string, string, string];
  return now !== first && now.startsWith(had);
}

/** What a box that held our paste alone shows now: that, our paste with something typed after it, or neither. */
export function queueBoxShows(agent: string | null, screen: string, sent: string): "ours" | "more" | "other" {
  if (queueBoxHolds(agent, screen, sent)) return "ours";
  const ours = inkOf(sent);
  return queueBoxes(agent, screen).some(({ rows, cut }) => {
    const sign = signOf(rows), first = inkOf(rows[0] ?? "");
    return inkOf(rows.join("")).startsWith(ours) || PASTE_SIGNS[agent!]!(sent).test(sign.slice(0, sign.indexOf("]") + 1))
      || (cut && first !== "" && ours.includes(first));
  }) ? "more" : "other";
}
