import { ANSI_RE, KEY, SOLID_RULE_RE, finishPrompt, keySteps, navigationKeys, own, type DialogReader, type ParsedPrompt } from "./shared.ts";

const hint = "↑/↓ select · enter accept · ctrl+d decline · esc cancel";
const other = "Other (type your answer)";
const editing = "Other (type your answer below)";

export const readers: readonly DialogReader[] = [{
  id: "copilot-question", agents: ["copilot"], priority: 20, reread: "each-move", list: "none",
  // Like Pi's questionnaire, only readKnownPrompt can supply a verified pending call.
  parse: () => null,
}];

/** The detection frame has no editor-buffer metadata: placeholder and typed text can be identical. */
export function copilotOtherEditor(screen: string): boolean {
  const lines = screen.replace(ANSI_RE, "").trimEnd().split(/\r?\n/).map(line => line.trimEnd());
  const footer = lines.map(line => line.trim()).lastIndexOf(hint);
  return footer >= 2 && (lines[footer - 2] === ` ❯ ${editing}` || lines[footer - 2] === ` ❯ ${other}`) && lines[footer - 1] === ""
    && SOLID_RULE_RE.test(lines[footer + 1]?.trim() ?? "") && SOLID_RULE_RE.test(lines.at(-1)?.trim() ?? "");
}

/**
 * Match the whole live single-choice panel, not the same question quoted in a turn above the composer. The field's
 * description, when the call gives one, is drawn under its title (1.0.121: "Pick a color:" then "Choose Red or Blue,
 * or type your own"), above the choices. The field's default, when it gives one, is marked "✓" while the cursor is on
 * another row (" ✓ Red" above " ❯ Blue").
 */
export function copilotQuestion(screen: string, call: string): ParsedPrompt | null {
  const lines = screen.replace(ANSI_RE, "").trimEnd().split(/\r?\n/).map(line => line.trimEnd());
  if (!SOLID_RULE_RE.test(lines.pop()?.trim() ?? "") || lines.pop()?.trim() !== hint || lines.pop() !== "") return null;
  const header = lines.lastIndexOf(" Copilot needs information.");
  if (header < 1 || !SOLID_RULE_RE.test(lines[header - 1]!.trim())) return null;
  const panel = lines.slice(header + 1);
  const split = panel.indexOf("");
  if (split !== 1 || !panel[0]!.trim() || !/^ [^ ].*:$/.test(panel[2] ?? "")) return null;
  let first = 3;
  while (/^ [^ ❯✓]/u.test(panel[first] ?? "")) first++;
  const description = panel.slice(3, first).map(line => line.trim()).join(" ") || null;
  const rows = panel.slice(first).map(line => /^ (❯ |✓ |  )(\S.*)$/u.exec(line));
  if (rows.length === 0 || rows.some(row => !row) || rows.filter(row => row?.[1] === "❯ ").length !== 1
    || rows.filter(row => row?.[1] === "✓ ").length > 1) return null;
  const labels = rows.map(row => row![2]!);
  if (new Set(labels).size !== labels.length) return null;
  const choices = labels.at(-1) === other ? labels.slice(0, -1) : labels;
  const selectedIndex = rows.findIndex(row => row?.[1] === "❯ ");
  if (labels.includes(editing) || selectedIndex >= choices.length) return null;
  return finishPrompt("copilot", {
    kind: "question", title: panel[2]!.trim().slice(0, -1), question: panel[0]!.trim(), body: description,
    // Decline and Cancel are the panel's own ctrl+d and Esc: Copilot answers its call "The user is not available to
    // respond" and "User cancelled the request." (1.0.121)
    options: [...choices.map(label => ({ label, description: null })), { label: own("Decline"), description: null }, { label: own("Cancel"), description: null }],
    multi_select: false, custom_option_index: null,
  }, {
    responder: "copilot-question", menuLabels: [...choices, "Decline", "Cancel"], selectedIndex,
    checkedOptionIndices: [], customMenuIndex: null, rejectWithEscapeIndex: choices.length + 1,
    optionSteps: [...choices.map((_, index) => keySteps([...navigationKeys(index - selectedIndex), KEY.enter])), keySteps(["ctrl+d"]), keySteps([KEY.escape])],
  }, { call });
}

/** The question and its named choices, Decline and Cancel left out: what the transcript's pending call names. */
export function copilotQuestionCommand(card: ParsedPrompt): string {
  return JSON.stringify([card.question, card.options.slice(0, -2).map(option => option.label)]);
}
