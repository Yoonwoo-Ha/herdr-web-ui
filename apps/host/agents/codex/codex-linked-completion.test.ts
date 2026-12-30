import { expect, test } from "bun:test";
import { footedAnswerMatches, footedShortTranscript, footedTailTranscript } from "./codex-footed.ts";
import type { Candidate } from "./codex-screen-match.ts";
import { tipStripped } from "./tip/codex-tip.ts";
import { matchCodexTranscript } from "./codex.ts";

const prompt = "Start the local development server.";
const answer = "The local server is ready. [http://127.0.0.1:4317](http://127.0.0.1:4317) is the address.\n\nUse a development account to sign in.";
const event = (payload: unknown) => JSON.stringify({ type: "event_msg", payload });
const candidate = (path: string, text = answer, asked = prompt) => ({ path, text: [
  event({ type: "item_completed", turn_id: "t", item: { type: "UserMessage", content: [{ text: asked }] } }),
  JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text }] } }),
  event({ type: "task_complete", turn_id: "t", last_agent_message: text }),
].join("\n") });
const screen = `› ${prompt}

• The local server is ready. http://127.0.0.1:4317 (http://127.0.0.1:4317) is the address.

  Use a development account to sign in.

  Worked for 17s • 3:50 PM

  1 background terminal running · /ps to view · /stop to close

  ⚠ weekly limit: 12% left · /status

› Ask Codex to do anything

  GPT-6.1 Terra xhigh Fast · main · Context 49% left
  ← for agents · ? for shortcuts`;

test("matches a complete linked reply with a native background-terminal notice", () => {
  expect(matchCodexTranscript(screen, [candidate("own")])).toBe("own");
  expect(matchCodexTranscript(screen.replace("  1 background terminal running · /ps to view · /stop to close\n", ""), [candidate("own")])).toBe("own");
});

const tip = "  └ Tip: When voice is available, use /voice to start or stop a voice conversation.";
const withTip = (reply: string) => screen.replace(/• The local[\s\S]*?to sign in\./, `• ${reply}\n${tip}`);

// As the callers read a screen above a Codex tip: as read, and without the tip only where that binds none
const readAsCallers = <Rest extends unknown[]>(match: (screen: string, candidates: Candidate[], ...rest: Rest) => string | null) =>
  (screen: string, candidates: Candidate[], ...rest: Rest): string | null => {
    const found = match(screen, candidates, ...rest);
    const tipless = found === null ? tipStripped(screen, candidates) : null;
    return found ?? (tipless === null ? null : match(tipless, candidates, ...rest));
  };
const matchRead = readAsCallers(matchCodexTranscript), shortRead = readAsCallers(footedShortTranscript), tailRead = readAsCallers(footedTailTranscript);

test("a long reply and a literal voice tip compete for the same turn (#5564)", () => {
  const reply = "The ridge survey followed the old trail across the northern slopes, where the team counted eleven cairns.";
  const plain = candidate("own", reply);
  const literal = candidate("other", `${reply}\n${tip.trim()}`);
  expect(matchRead(withTip(reply), [plain])).toBe("own");
  expect(matchRead(withTip(reply), [literal])).toBe("other");
  // the reply anchors the plain one, as on origin/main: the literal one's quoted tip is not part of the answer drawn
  expect(matchRead(withTip(reply), [plain, literal])).toBe("own");
  expect(matchRead(withTip(reply), [plain, candidate("other", "A different result.")])).toBe("own");
});

test("a voice tip cannot supply the only letters of a short reply (#5564)", () => {
  const punctuation = candidate("own", "...");
  const owners = new Set(["own"]);
  expect(shortRead(withTip("...").replace(`\n${tip}`, ""), [punctuation], owners)).toBeNull();
  expect(shortRead(withTip("..."), [punctuation], owners)).toBeNull();
});

test("reads the finished reply above the Codex voice tip (#5564)", () => {
  const tipped = screen.replace("to sign in.", `to sign in.\n${tip}`);
  const own = candidate("own");
  const owners = new Set(["own"]);
  expect(matchRead(tipped, [own])).toBe("own");
  expect(matchRead(tipped.replace("start or stop", "start or\n    stop"), [own])).toBe("own");
  expect(matchRead(tipped, [own, candidate("other")])).toBeNull();
  expect(matchRead(tipped.replace("stop a voice", "record a voice"), [own])).toBe("own");
  expect(matchRead(tipped.replace("to sign in.", "to sign out."), [own])).toBeNull();

  const short = candidate("own", "OK");
  const brief = tipped.replace(/• The local[\s\S]*?to sign in\./, "• OK");
  expect(shortRead(brief, [short], owners)).toBe("own");
  const quoted = candidate("other", `OK\n${tip.trim()}`);
  expect(shortRead(brief, [short, quoted], owners)).toBeNull();
  expect(matchRead(brief, [quoted])).toBe("other");
  expect(matchRead(brief, [short, quoted])).toBeNull();

  const tail = "The ridge survey followed the old trail across the northern slopes, where the team counted eleven cairns.";
  const clipped = brief.slice(brief.indexOf("• OK")).replace("• OK", `  ${tail}`);
  const long = candidate("own", `First the team met at the bridge. ${tail}`);
  expect(tailRead(clipped, [long], owners)).toBe("own");
  const literal = candidate("own", `The survey started at dawn. ${tail}\n${tip.trim()}`);
  // read as on origin/main: a clipped reply ending in a quoted tip is not stripped of it, and binds nothing
  expect(tailRead(clipped, [literal], owners)).toBeNull();
  // as on origin/main, the clipped text anchors the one that ended on it
  expect(matchRead(clipped, [literal, candidate("other", tail)])).toBe("other");
  expect(tailRead(clipped, [literal, candidate("other", tail)], owners)).toBeNull();
  expect(tailRead(clipped, [long, candidate("other", tail)], owners)).toBeNull();
  expect(tailRead(clipped, [long, candidate("other", `${tail}\n${tip.trim()}`)], owners)).toBeNull();
});

// Tips Codex 0.177.4 draws under a finished answer, as its binary holds them (code drawn plain, a key as the TUI
// shows it): the ones seen live, and the longest one there
const codexTips = [
  "When plugins are enabled, use /plugins to browse plugins.",
  "Use /status to see the current model, approvals, token usage, and more.",
  "Use /fork to branch the current chat into a new one.",
  "Use /export to save your conversation as Markdown.",
  "Press f3 to search this conversation.",
  "When signed in with ChatGPT, use /usage to check your account usage and access available usage limit resets.",
  "Press ^r to search previously entered prompts.",
  "When voice is available, use /voice settings to choose which voice Codex uses in voice mode.",
  "When voice is available, use /voice to start or stop a voice conversation.",
  "Run codex mcp add openaiDeveloperDocs --url https://developers.openai.com/mcp to enable the OpenAI documentation MCP in Codex.",
];
const tipRows = (text: string, width: number): string => {
  const rows: string[] = [];
  let row = "  └ Tip:";
  for (const word of text.split(" ")) {
    if (row.length + 1 + word.length > width && row.trim() !== "") { rows.push(row); row = "   "; }
    row += ` ${word}`;
  }
  return [...rows, row].join("\n");
};

test("reads the finished reply above any Codex tip, on one row or wrapped, and lets a quoted one compete (#5564)", () => {
  const reply = "The ridge survey followed the old trail across the northern slopes, where the team counted eleven cairns.";
  const owners = new Set(["own"]);
  for (const text of codexTips) for (const width of [160, 48]) {
    const tipped = screen.replace("to sign in.", `to sign in.\n${tipRows(text, width)}`);
    expect(matchRead(tipped, [candidate("own")])).toBe("own");
    expect(matchRead(tipped, [candidate("own"), candidate("other", `${answer}\n└ Tip: ${text}`)])).toBeNull();
    expect(matchRead(withTip(reply).replace(tip, tipRows(text, width)), [candidate("own", reply)])).toBe("own");
    expect(matchRead(withTip(reply).replace(tip, tipRows(text, width)), [candidate("own", reply), candidate("other", `${reply}\n└ Tip: ${text}`)])).toBe("own");
    expect(shortRead(withTip("OK").replace(tip, tipRows(text, width)), [candidate("own", "OK")], owners)).toBe("own");
    expect(shortRead(withTip("OK").replace(tip, tipRows(text, width)), [candidate("own", "OK"), candidate("other", `OK\n└ Tip: ${text}`)], owners)).toBeNull();
  }
});

test("recognizes every integer percentage from zero to 100 in either notice order", () => {
  for (let threshold = 0; threshold <= 100; threshold++) {
    const notice = `⚠ Heads up, you have less than ${threshold}% of your weekly limit left. Run /status for a breakdown.`;
    const withRemaining = screen.replace("12% left", `${threshold}% left`);
    const wrapped = notice.replace("weekly limit", "weekly\n  limit");
    for (const text of [withRemaining.replace("  1 background", `${notice}\n\n  1 background`), withRemaining.replace("  ⚠ weekly", `${notice}\n\n  ⚠ weekly`), withRemaining.replace("  1 background", `${wrapped}\n\n  1 background`)]) {
      expect(matchCodexTranscript(text, [candidate("own")])).toBe("own");
      expect(matchCodexTranscript(text.replace("Run /status for a breakdown.", "Run /status to proceed."), [candidate("own")])).toBeNull();
    }
  }
});

test("does not discard impossible percentages or different warning text", () => {
  for (const percentage of ["101", "1000", "-1", "9.5"]) {
    const invalid = `⚠ Heads up, you have less than ${percentage}% of your weekly limit left. Run /status for a breakdown.`;
    expect(matchCodexTranscript(screen.replace("  1 background", `${invalid}\n\n  1 background`), [candidate("own")])).toBeNull();
    expect(matchCodexTranscript(screen.replace("12% left", `${percentage}% left`), [candidate("own")])).toBeNull();
  }
});

const text = "The implementation preserves request metadata and trace identifiers while masking sensitive values.";
const url = "http://127.0.0.1:4317";
const shownAs = (literal: string) => screen.replace(/• The local[\s\S]*?to sign in\./, `• ${literal.replaceAll("\n", "\n  ")}`);
const owners = new Set(["own", "rendered", "other"]);
const unfinished = (path: string, text: string, older: boolean) => ({ path, text: [
  ...older ? [event({ type: "task_complete", turn_id: "old", last_agent_message: "A previous unrelated result." })] : [],
  event({ type: "item_completed", turn_id: "t", item: { type: "UserMessage", content: [{ text: prompt }] } }),
  JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text }] } }),
].join("\n") });
const spaced = [`${text} Read report (docs/my report.md) for details.`, `${text} Read [report](/repo/docs/my report.md) for details.`] as const;
const collisions: [string, string, { path: string; text: string }][] = [
  // a local link whose path has a space, shown relative to the folder
  ["a spaced local link", spaced[0], candidate("rendered", spaced[1])],
  // a bare URL, shown followed by itself
  ["a bare URL", `${text} Address: ${url} (${url}).`, candidate("rendered", `${text} Address: ${url}.`)],
  // an ordered list Codex numbers on from its first marker
  ["a renumbered list", `${text}\n\n4. Verify the project account.\n5. Submit the supporting documents.`, candidate("rendered", `${text}\n\n4. Verify the project account.\n8. Submit the supporting documents.`)],
  // a reference link, shown as its label alone
  ["a reference link", `${text} Read report for details.`, candidate("rendered", `${text} Read [report][ref] for details.\n\n[ref]: https://example.com/report`)],
  ["an unfinished turn", spaced[0], unfinished("rendered", spaced[1], false)],
  ["an unfinished turn after an older finished one", spaced[0], unfinished("rendered", spaced[1], true)],
  ["its prompt cut from the read", spaced[0], { path: "rendered", text: unfinished("rendered", spaced[1], false).text.split("\n").slice(1).join("\n") }],
  ["its finished turn's prompt cut from the read", spaced[0], { path: "rendered", text: candidate("rendered", spaced[1]).text.split("\n").slice(1).join("\n") }],
];
for (const [kind, literal, rendered] of collisions) {
  test(`keeps an exact reply unbound while a same-prompt conversation's answer with ${kind} may render the same`, () => {
    expect(matchCodexTranscript(shownAs(literal), [candidate("own", literal), rendered], new Set(), new Map(), false, owners)).toBeNull();
  });
}

test("keeps an exact reply unbound while a same-prompt conversation answered otherwise (accepted false refusal)", () => {
  for (const [literal, other] of [
    [`${text} Read report (docs/report.md) for details.`, `${text} Read [summary](/repo/docs/summary.md) for details.`],
    [spaced[0], `${text} Read [summary](/repo/docs/my summary.md) for details.`],
    [`${text} Address: ${url} (${url}).`, `${text} Address: http://127.0.0.1:4321.`],
    [`${text}\n\n4. Verify the project account.\n5. Submit the supporting documents.`, `${text}\n\n4. Close the project account.\n8. Submit the supporting documents.`],
  ] as const) {
    expect(matchCodexTranscript(shownAs(literal), [candidate("own", literal), candidate("other", other)], new Set(), new Map(), false, owners)).toBeNull();
  }
});

test("matches a sandbox link with the address Codex prints after its label", () => {
  const label = "전체 정리 내역과 항목별 보존 사유";
  const uri = "sandbox:/mnt/data/report.md";
  const recorded = `[${label}](${uri})`;
  expect(footedAnswerMatches(recorded, `${label} (${uri})`)).toBe(true);
  expect(footedAnswerMatches(recorded, `${label} (sandbox:/mnt/data/other.md)`)).toBe(false);
});

test("keeps a parenthesized sandbox address single after a formatted label", () => {
  const uri = "sandbox:/mnt/data/report.md";
  const recorded = `**내역** (${uri})`;
  expect(footedAnswerMatches(recorded, `내역 (${uri})`)).toBe(true);
  expect(footedAnswerMatches(recorded, `내역 (${uri} (${uri}))`)).toBe(false);
});

test("matches an exact or rendered reply when its conversation is the only one asked the prompt shown", () => {
  const elsewhere = candidate("other", "The release notes list three fixes and one new setting for remote access.", "Summarize the release notes.");
  for (const [shown, recorded] of [[shownAs(spaced[0]), spaced[0]], [screen, answer]] as const) {
    expect(matchCodexTranscript(shown, [candidate("own", recorded), elsewhere], new Set(), new Map(), false, owners)).toBe("own");
    expect(matchCodexTranscript(shown, [candidate("own", recorded)], new Set(), new Map(), false, owners)).toBe("own");
  }
});

test("matches an exact reply while another conversation asked the prompt only before its latest finished turn", () => {
  const turn = (id: string, asked: string, said: string) => [
    event({ type: "item_completed", turn_id: id, item: { type: "UserMessage", content: [{ text: asked }] } }),
    JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: said }] } }),
    event({ type: "task_complete", turn_id: id, last_agent_message: said }),
  ];
  const notes = "The release notes list three fixes for reconnecting panes and one new setting for remote access from a phone.";
  const later = { path: "other", text: [...turn("a", prompt, "The build cache was cleared and the dependencies were installed again."),
    ...turn("b", "Summarize the release notes.", notes)].join("\n") };
  for (const [shown, recorded] of [[shownAs(spaced[0]), spaced[0]], [screen, answer]] as const) {
    const own = candidate("own", recorded);
    for (const order of [[own, later], [later, own]]) {
      expect(matchCodexTranscript(shown, order, new Set(), new Map(), false, owners)).toBe("own");
    }
  }
  const literal = `${text} Read report for details.`;
  for (const said of [notes, `${text} Read [report][ref] for details.\n\n[ref]: https://example.com/a-long-reference-target-not-on-screen`]) {
    const cut = { path: "other", text: turn("b", prompt, said).slice(1).join("\n") };
    expect(matchCodexTranscript(shownAs(literal), [candidate("own", literal), cut], new Set(), new Map(), false, owners)).toBeNull();
  }
  const again = { path: "other", text: [...later.text.split("\n"), event({ type: "item_completed", turn_id: "c", item: { type: "UserMessage", content: [{ text: prompt }] } })].join("\n") };
  expect(matchCodexTranscript(screen, [candidate("own"), again], new Set(), new Map(), false, owners)).toBeNull();
  const literal2 = `${text} Read report for details.`;
  const reference = `${text} Read [report][ref] for details.\n\n[ref]: https://example.com/a-long-reference-target-not-on-screen`;
  const begun = { path: "other", text: [...turn("a", prompt, reference), event({ type: "item_completed", turn_id: "b", item: { type: "UserMessage", content: [{ text: "Summarize the release notes." }] } })].join("\n") };
  const idless = { path: "other", text: [event({ type: "user_message", message: prompt }), turn("a", prompt, reference)[1]!,
    event({ type: "task_complete", last_agent_message: reference }), event({ type: "user_message", message: "Summarize the release notes." })].join("\n") };
  for (const other of [begun, idless]) {
    expect(matchCodexTranscript(shownAs(literal2), [candidate("own", literal2), other], new Set(), new Map(), false, owners)).toBeNull();
  }
});

test("keeps changed, ambiguous, unfinished and unknown replies unbound", () => {
  expect(matchCodexTranscript(screen, [candidate("own"), candidate("twin")])).toBeNull();
  expect(matchCodexTranscript(screen.replaceAll(":4317", ":4321"), [candidate("own")])).toBeNull();
  expect(matchCodexTranscript(screen.replace("to sign in", "to log out"), [candidate("own")])).toBeNull();
  const unfinished = { path: "unfinished", text: event({ type: "item_completed", turn_id: "other", item: { type: "UserMessage", content: [{ text: prompt }] } }) };
  expect(matchCodexTranscript(screen, [candidate("own"), unfinished])).toBeNull();
  expect(matchCodexTranscript(screen.replace("/stop to close", "/stop to proceed"), [candidate("own")])).toBeNull();
});
