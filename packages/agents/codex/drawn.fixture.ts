/**
 * Codex for properties that need hundreds of its screens and records. The screens are drawn without colours as the
 * recordings of 0.179.0 and 0.180.0 beside this file have them: what was said, what its tools printed, its line for
 * messages with the status under it, and what takes the place of that line.
 */
export type Said = { user: string } | { answer: string } | { ran: string; printed?: string } | { warns: string } | { over: true } | { /** Somebody broke it off, and so many of its commands told only after that what they had printed. */ stopped: number };

export interface Drawn {
  cols: number;
  /** Its line stands between two rules, or on a ground of its own that is no sign. */
  ruled: boolean;
  status: readonly string[];
  /** So many rows that has at most. A high pane has room for more, and a low one for none, nor for what stands under it. */
  most?: number;
  /** No empty row stands under its line, as earlier tests have it. */
  tight?: boolean;
  works?: boolean;
  /** What somebody has typed and not sent. */
  draft?: string | undefined;
  /** In the place of its line: whether it may run this, or a list of its own. */
  asks?: string | undefined;
  lists?: boolean;
}

function wrapped(text: string, cols: number, first: string, rest = " ".repeat(first.length)): string[] {
  const rows: string[] = [];
  let row = "";
  for (const word of text.split(" ")) {
    if (row && row.length + 1 + word.length > cols - 1 - first.length) { rows.push(row); row = word; } else row = row ? `${row} ${word}` : word;
  }
  return [...rows, row].map((part, at) => `${at ? rest : first}${part}`.trimEnd());
}

/** Parted at a blank or behind a hyphen. What has no room is cut, in the midst of an ID as well. */
function statusOf(items: readonly string[], cols: number, most: number): string[] {
  const rows = [""], width = cols - 3;
  for (const part of items.join(" · ").split(/(?<=[ -])/)) {
    if ((rows.at(-1)! + part).trimEnd().length > width) {
      if (rows.length === most) return rows.map((row, at) => `  ${at === most - 1 ? `${row.trimEnd().slice(0, width - 1)}…` : row.trimEnd()}`);
      rows.push("");
    }
    rows[rows.length - 1] += part;
  }
  return rows.map((row) => `  ${row.trimEnd()}`);
}

export const banner = ["  >_ OpenAI Codex (v0.180.0)", "     /srv/shop", ""];
/** What /status drew into the conversation up to 0.177, as the snapshots of codex-rs/tui have it: it begins as a conversation does. */
export const card = [
  banner[0]!, "", "  Visit https://chatgpt.com/codex/settings/usage for up-to-date", "  information on rate limits and credits", "", "  Model:           gpt-6 (reasoning high, summaries auto)",
  "  Directory:       /srv/shop", "  Permissions:     Workspace write, Ask for approval", "  Agents.md:       <none>", "", "  Token usage:     1.2K total  (800 input + 400 output)",
  "  Context window:  100% left (1.2K used / 272K)", "  Weekly limit:    [███░░░░░░░░░░░░░░░░░] 14% left (resets 10:10 on 22 Dec)", "",
];

const STOPPED = "Conversation interrupted - tell the model what to do differently. Something went wrong? Hit `/feedback` to report the issue.";
/** What it has drawn of a conversation, each part followed by an empty row. */
export const talk = (said: readonly Said[], cols: number): string[] => said.flatMap((one) =>
  "user" in one ? [...one.user.split("\n").flatMap((line, at) => wrapped(line, cols, at ? "  " : "› ")), ""]
    : "answer" in one ? [...one.answer.split("\n").flatMap((line, at) => wrapped(line, cols, at ? "  " : "• ", line.startsWith("> ") ? "  > " : "  ")), ""]
      : "warns" in one ? [...wrapped(one.warns, cols, "⚠ ", "  "), ""]
        : "ran" in one ? [...wrapped(`${one.printed === undefined ? "Running" : "Ran"} ${one.ran}`, cols, "• ", "  │ "), ...one.printed?.split("\n").flatMap((line, at) => wrapped(line, cols, at ? "    " : "  └ ", "    ")) ?? [], ""]
          : "stopped" in one ? [...wrapped(STOPPED, cols, "■ ", "  "), ""]
            : ["  Worked for 3s • 10:05 AM", ""]);

/** The lowest rows: its line for messages, or what stands there in its place. */
export function lowest({ cols, ruled, status, most = 2, tight, works, draft, asks, lists }: Drawn): string[] {
  if (asks !== undefined) {
    return [
      "  Would you like to run the following command?", "", "  Reason: May I run it outside the sandbox?", "", ...wrapped(`$ ${asks}`, cols, "  "), "", "",
      "› 1. Yes, proceed (y)", ...wrapped(`2. Yes, and don't ask again for commands that start with \`${asks}\` (p)`, cols, "  ", "     "),
      ...wrapped("3. No, and tell Codex what to do differently (esc)", cols, "  ", "     "), "", "  Press enter to confirm or esc to cancel",
    ];
  }
  if (lists) return ["  Select Reasoning Level for gpt-6", "", "› 1. Low (default)    Fast responses", "  2. High             Greater depth", "", "  enter default · s session · esc back"];
  const line = draft === undefined ? ["› Ask Codex to do anything"] : draft.split("\n").flatMap((row, at) => wrapped(row, cols, at ? "  " : "› ", "  "));
  const hint = draft === undefined ? [`  ← for agents · ${works ? "esc to interrupt" : "? for shortcuts"}`] : works ? ["  tab to queue message"] : [];
  const rule = ruled ? "─".repeat(cols) : "";
  return [...works ? ["• Working (3s • esc to interrupt)", ""] : [], rule, ...line, ...tight && !ruled ? [] : [rule], ...most > 0 ? [...statusOf(status, cols, most), ...hint] : []];
}

const AT = "2026-12-30T10:00:00.000Z";
/** The lines of its record for what was said. A call has its answer only once that is there. */
export const recorded = (said: readonly Said[], first = 0, timestamp = AT): object[] => said.flatMap((one, at): object[] => {
  const item = (payload: object): object => ({ timestamp, type: "response_item", payload }), event = (payload: object): object => ({ timestamp, type: "event_msg", payload }), call = `call_${first + at}`;
  if ("user" in one) return [event({ type: "task_started", turn_id: call }), item({ type: "message", role: "user", content: [{ type: "input_text", text: one.user }] })];
  if ("answer" in one) return [item({ type: "message", role: "assistant", content: [{ type: "output_text", text: one.answer }] })];
  if ("over" in one) return [event({ type: "task_complete" })];
  if ("stopped" in one) return [event({ type: "turn_aborted", reason: "interrupted" }), ...Array.from({ length: one.stopped }, (_, n) => item({ type: "function_call_output", call_id: `${call}_${n}`, output: "x".repeat(30_000) }))];
  if ("warns" in one) return [];
  return [item({ type: "function_call", name: "exec_command", call_id: call, arguments: JSON.stringify({ cmd: one.ran }) }), ...one.printed === undefined ? [] : [item({ type: "function_call_output", call_id: call, output: one.printed })]];
});
/** The first line of a record. `of`: the conversation that it goes on from, where that was forked. */
export const head = (id: string, cwd: string, of?: { id: string; lines: number; bytes: number }): object => ({
  timestamp: AT, type: "session_meta",
  payload: { id, session_id: id, cwd, source: "cli", originator: "codex-tui", ...of && { forked_from_id: of.id, history_base: { thread_id: of.id, end_byte_offset: of.bytes, end_ordinal_exclusive: of.lines } } },
});
