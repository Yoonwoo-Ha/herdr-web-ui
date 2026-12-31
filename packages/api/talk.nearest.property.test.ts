/** Each agent carries out the command that was sent, or none, whatever its Enter makes of a name that it lacks (fast-check). */
import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DRAWINGS, drawn, isKnown } from "../agents/pastes.fixture.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { inNoTime, pane } from "./talk.fixture.ts";

/** `by`: what a plugin has added, of which Ovis knows nothing, or a file here. `isAhead`: it goes before others that fit as well. `args`: made of another name it waits for words, and `wants` does so always. */
interface Command { names: string[]; what: string; by?: "plugin" | "file"; isAhead?: true; args?: true; wants?: true }
/** `name|other-name what it does`, by the public source of each: such as the search for another name finds. */
const all = (rows: string[], more: Omit<Command, "names" | "what"> = {}): Command[] => rows.map((row) => { const [, names = "", what = ""] = /^(\S+) (.*)$/.exec(row)!; return { names: names.split("|"), what, ...more }; });
const LONG = "verification-before-completion-of-all", ADDED = all(["frobnicate Frobs it", "sync-all Take all of it over", `${LONG} Look at it once more`], { by: "plugin" });
const GROK = [...ADDED, ...all(["always-approve Toggle always-approve mode (skip all permission prompts)", "new|clear Start a new session", "compact Compact conversation history", "tasks List background tasks, subagents, and scheduled tasks", "jump Jump to a turn in the conversation", "logout Log out and return to the login screen", "timestamps Toggle message timestamps on/off",
  "toggle-mouse-reporting Toggle terminal mouse reporting", "release-notes|changelog View release notes for the current version", "quit|exit Quit the application", "settings|config|preferences|prefs Open the settings modal"]), ...all(["docs|howto|guides Open How-to Guides or online Build docs", "doctor|terminal-setup|terminal-check|terminal-info Check this session and show available fixes",
  "export Export the current conversation to a file or clipboard", "debug Toggle debug overlays", "model|m Switch the active model"], { args: true }), ...all(["team:ship What the team does before it ships"], { by: "plugin" }), ...all(["imagine Make a picture of words"], { args: true, wants: true })];
const OMP = [...ADDED, ...all(["model|models Switch model for this session", "modelpreset Save and switch model presets", "restart Start omp anew in place", "reload-plugins Reload skills, commands and plugins", "setup|providers Open provider setup", "debug Open debug tools selector", "branch|rewind Rewind to a previous message", "goal Toggle goal mode",
  "cleanse Hand off what keeps failing", "compact Manually compact the session context", "new Start a new session", "stats Launch the local stats dashboard", "logout Logout from OAuth provider"])];
const GJC = [...ADDED, ...all(["goal Plan and track an autonomous goal", "fresh-audit Audit this session's premise with an isolated critic", "export Export this session to an HTML file", "import-session Import a Codex or Claude transcript into native GJC history"], { isAhead: true }), ...all(["new Start a new session", "clear Clear context while preserving this session ID", "fork Choose an earlier prompt to continue in a new session",
  "handoff Generate a handoff and continue in a new session", "model|models Select model (opens selector UI)", "session Show session info or delete the current session transcript/artifacts", "exit|quit Exit the application", "background|bg Detach UI and continue running in background", "compact Compact context and continue this session", "resume Resume a previous session", "logout Logout from OAuth provider", "skill:ralplan Has a plan made and agreed on", "skill:deep-interview Asks until it is clear what is wanted"]),
  ...all(["go What the person has written there", "skill:audit Looks the books over", "skill:deploy Brings it to the shop", "skill:portal Opens the gate", "skill:claude-api Tells how to write to it", "skill:go Goes on"], { by: "file" })];
const MUSE = [...ADDED, ...all(["goal Start or manage continuous work toward a goal", "model Choose model", "new|clear Clear terminal and start a fresh session", "permissions choose what Muse Code is allowed to do", "compact Summarize the conversation to free up context", "status Show how the session stands", "stop Stop all that runs in the background"])];
const GEMINI = [...ADDED, ...all(["clear|new Clear the screen and start a new session", "compress|summarize|compact Compresses the context by replacing it with a summary", "quit|exit Exit the cli", "stats|usage Check session stats", "tasks|bg|background Toggle background tasks view", "restore Restore a tool call", "docs Open the documentation in your browser", "model Choose the model", "auth Manage authentication", "bug-memory Write down what fills the memory"])];
/**
 * What Enter does with a pasted name. `opens`: a paste opens a list, and it takes the first row of that. `completes`: it makes the best one of it, and no list shows that.
 * `plain`: it takes what stands there. `isSure`: a name that it has runs by that, and its list shows the first name of each. For Muse nobody has recorded it.
 */
const PROGRAMS: Readonly<Record<string, { its: Command[]; how: "opens" | "completes" | "plain" | "unknown"; isSure?: true }>> = {
  "grok 1.0.116": { its: GROK, how: "opens" }, "omp 18.14.0": { its: OMP, how: "opens" }, "omp 19.4.5": { its: OMP, how: "plain" }, "gjc 0.23.4": { its: GJC, how: "completes" },
  "gemini 0.74.1": { its: GEMINI, how: "opens", isSure: true }, "muse 1.5.5": { its: MUSE, how: "unknown" }, "pi 1.4.0": { its: OMP, how: "plain" }, "omo 5.1.203": { its: OMP, how: "plain" }, "kimi 2.11.1": { its: OMP, how: "plain" },
};
/** Usual names for a command that they lack, some that are only begun or a part of one, and one for Grok that only a file here has. */
const LACKS = ["clean", "start", "test", "lint", "port", "check", "ask", "up", "bug", "save", "load", "reset", "run", "ship", "audit", "Deploy", "deploy", "ralplan", "deep-interview", "claude-api", "app"], BEGUN = ["comp", "go", "logo", "New", "summ", "dep", "aud"], UNREAD = "compa";
const inOrder = (name: string, text: string): boolean => { let at = 0; for (const letter of text.toLowerCase()) if (letter === name[at]?.toLowerCase()) at++; return at >= name.length; };
/** The name as these lists show it where they have no room for all of it: Grok ends it with a sign, omp and Gemini do not. */
function shownBy(agent: string, name: string, columns: number): string {
  if (agent === "grok") { const room = Math.min(39, Math.floor((columns - 10) * 3 / 5) - 1); return name.length > room ? `${name.slice(0, room - 1)}…` : name; }
  return agent === "omp" ? name.slice(0, columns > 40 ? 30 : 33) : agent === "gemini" ? name.slice(0, Math.floor(columns / 2) - 2) : name;
}
interface Found { name: string; rank: number; of: Command }
/** Rank 0 is the very name, 1 one that begins so, 2 any other that has its letters in order, and 3 one that only says so, of which omp shows the row, but takes nothing by it. */
const found = (name: string, { its }: { its: readonly Command[] }, says: boolean): Found[] => its.flatMap((of): Found[] => {
  const [best] = of.names.map((one) => ({ name: one, rank: one === name || one.endsWith(`:${name}`) ? 0 : one.startsWith(name.toLowerCase()) ? 1 : inOrder(name, one) ? 2 : 9 })).sort((a, b) => a.rank - b.rank);
  return best!.rank < 9 ? [{ ...best!, of }] : says && inOrder(name, of.what) ? [{ name: of.names[0]!, rank: 3, of }] : [];
}).sort((a, b) => a.rank - b.rank);
/** Gajae Code's own order: what begins so, what has that for a word of its name, or within one, and then all whose name or words have its letters in order. */
const completed = (name: string): Found | undefined => GJC.flatMap((of) => of.names.map((one): Found => {
  const parts = one.split(/[^a-z\d]+/), low = name.toLowerCase(), all = low.replace(/[^a-z\d]/g, ""), rank = one.startsWith(low) ? 0 : parts.includes(low) ? 1 : parts.some((part) => part.includes(low)) ? 2 : inOrder(all, one) || inOrder(all, of.what) ? 3 : 9;
  return { name: one, rank: rank - (of.isAhead ? 0.5 : 0), of };
})).filter(({ rank }) => rank < 8).sort((a, b) => a.rank - b.rank)[0];

const home = mkdtempSync(join(tmpdir(), "nearest-")), HOMES = ["HOME", "USERPROFILE"];
/** With files of the person's for those that are by one. */
async function atHome(act: () => Promise<void>): Promise<void> {
  const before = HOMES.map((name) => process.env[name]);
  for (const [at, text] of [[`.grok/commands/${UNREAD}.md`, "Do it"], [".gjc/agent/commands/go.md", "Do it"], ...["audit", "deploy", "portal", "claude-api", "go"].map((name) => [`.gjc/agent/skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Does it\n---\nDo it`] as const)] as const) { mkdirSync(dirname(join(home, at)), { recursive: true }); writeFileSync(join(home, at), text); }
  try { for (const name of HOMES) process.env[name] = home; await act(); } finally {
    for (const [at, name] of HOMES.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
    rmSync(home, { recursive: true });
  }
}
interface How { columns: number; rows: number; status: "idle" | "working"; /** For Muse. */ opens: boolean; /** So many looks after the words the list is drawn. */ late: number; isElsewhere: boolean; over: string[]; /** What it writes meanwhile. */ then: string[]; lead: string }
const SAID = ["Fix the login", "/save", "Start a new session"], THEN = ["/save writes the file", "/new starts anew", "~/save 2.1k / 100k", "/** What the shop sells */"];
const how: fc.Arbitrary<How> = fc.record({
  columns: fc.integer({ min: 40, max: 140 }), rows: fc.integer({ min: 8, max: 45 }), status: fc.constantFrom("idle", "working"), opens: fc.boolean(), late: fc.nat(5), isElsewhere: fc.boolean(),
  over: fc.array(fc.constantFrom(...SAID), { maxLength: 30 }), then: fc.array(fc.constantFrom(...THEN), { maxLength: 3 }), lead: fc.constantFrom("", "", " ", "\n"),
});
const USUAL: How = { columns: 100, rows: 40, status: "idle", opens: true, late: 0, isElsewhere: false, over: [], then: [], lead: "" };

it("has each agent carry out the command that was sent wherever it has that, and never another one that its search takes for the nearest (#8962)", () => atHome(async () => {
  const sent = fc.constantFrom(...Object.entries(PROGRAMS).flatMap(([of, { its }]) => [...its.flatMap(({ names }) => names), ...LACKS, ...BEGUN, UNREAD].map((name): [string, string] => [of, name])));
  await fc.assert(fc.asyncProperty(sent, how, async ([of, name], { columns: width, rows, status, opens, late, isElsewhere, over, then, lead }) => {
    const program = PROGRAMS[of]!, { its, how, isSure } = program, drawing = DRAWINGS.find((one) => `${one.agent} ${one.of}` === of)!, { agent } = drawing, isOpen = how === "opens" || (how === "unknown" && opens);
    // at work some of them have another key, which takes no row, and what the others make of blanks before a command nobody has read
    fc.pre((status === "idle" || agent === "grok" || agent === "gjc") && (!lead || how === "completes" || (isOpen && !isSure && agent !== "muse")));
    // nobody has recorded how a list stands under a name that is wider than its terminal, nor how Muse draws one as wide as that
    const columns = Math.max(width, agent === "muse" ? 60 : name.length + 8), best = found(name, program, agent === "omp"), [first] = best;
    // Grok's list has as many rows as there is room for over its line
    const offers = isOpen ? best.slice(0, agent === "grok" ? Math.max(0, rows - 9) : undefined).map((one): [string, string] => [shownBy(agent, agent === "muse" || isSure ? one.of.names[0]! : one.name, columns), one.of.what]) : [], view = { columns, rows, over: [...over, ...then], offers };
    fc.pre(agent === "grok" || isKnown(drawing, view, { paste: `${lead}/${name}` }));
    // a file here says that Grok has this one: where no list shows there, nobody can tell that it has not
    fc.pre(name !== UNREAD || (agent === "grok" && offers.length > 0));
    const isBy = (one: string): boolean => its.some(({ names }) => names.includes(one)), knows = (one: string): boolean => its.some(({ names, by }) => names.includes(one) && (by === undefined || (by === "file" && !isElsewhere)));
    let line = "", did: string | undefined, seen = 0, looks = 0;
    const { talk, typed } = pane(agent, () => {
      for (const input of typed.slice(seen)) {
        if ("text" in input) [line, looks] = [input.text, 0];
        else if ("key" in input && line) {
          const now = line.trim().slice(1), taken = /\s$/.test(line) ? undefined : how === "completes" ? completed(now) : isOpen ? first : undefined, isIt = isSure && isBy(name);
          if (taken?.of.wants || (agent === "grok" && taken?.of.args && taken.rank !== 0)) { line = `/${taken.name} `; continue; }
          did = taken && !isIt && taken.rank !== 3 ? isSure ? taken.of.names[0] : taken.name : how === "completes" && taken ? taken.name : isBy(now) ? now : "words";
          line = "";
        }
      }
      seen = typed.length;
      // what it has only written down closes that list
      const now = { ...view, over: typed.length > 0 ? view.over : over, offers: looks++ < late || !line || /\s$/.test(line) ? [] : offers }, held = line ? { paste: line.trimEnd() } : undefined;
      return drawing.screen(now, held, held && drawing.line(held, now)).slice(-rows).join("\n");
    }, () => ({ status: did ? "working" : status, mark: did ? "2" : "1" }), undefined, { key: 0, look: 0, ...isElsewhere && { there: "/srv/shop" } });
    const { result } = await inNoTime(() => talk.message("p", { request: crypto.randomUUID(), text: `${lead}/${name}`, files: [], conversation: null }));
    // one that goes on from a name that is only begun is meant by that, but not where Ovis knows of the shorter one. Of Gajae Code nobody sees which one it takes, and Ovis has to know that as well
    const isWhole = knows(name) || (name === UNREAD && !isElsewhere), low = name.toLowerCase(), made = completed(name);
    const nearest = !first || first.of.wants || (agent === "grok" && first.of.args && first.rank !== 0) ? undefined : first.rank === 0 || (first.rank === 1 && !isWhole) ? first.name : undefined, literal = isBy(name) ? name : "words";
    const wanted = how === "completes" ? [name, `skill:${low}`].find(knows) ?? (made?.name.startsWith(low) && knows(made.name) ? made.name : literal)
      : offers.length === 0 ? agent !== "grok" ? literal : first?.of.wants ? undefined : knows(low) ? first!.name : undefined
      : agent === "muse" && knows(low) ? first!.name : isSure && first!.rank < 2 && knows(first!.name) ? first!.rank === 0 ? name : first!.of.names[0] : nearest;
    // omp's rows cannot be told from its line where a blank or an empty row is before the command, so there may be none of it
    const meant = agent === "omp" && lead && offers.length > 0 && did === undefined ? undefined : wanted;
    expect([of, name, did, result]).toEqual([of, name, meant, meant === undefined ? "unclear" : "delivered"]);
  }), { numRuns: 500, examples: ([
    // the one that switches all questions off is the only one of Grok's whose name has these letters
    ["grok 1.0.116", "save"], ["grok 1.0.116", "save", { status: "working", then: THEN }], ["grok 1.0.116", "save", { late: 4 }], ["grok 1.0.116", "save", { columns: 40, rows: 8, over: ["/save"] }], ["grok 1.0.116", "save", { over: ["/save"] }], ["grok 1.0.116", "save", { lead: " " }], ["grok 1.0.116", "quit", { rows: 8 }], ["grok 1.0.116", "quit", { then: THEN }],
    ["grok 1.0.116", "frobnicate", { over: ["/save"] }], ["grok 1.0.116", UNREAD], ["grok 1.0.116", UNREAD, { late: 4 }], ["grok 1.0.116", UNREAD, { isElsewhere: true }], ["grok 1.0.116", "ship"], ["grok 1.0.116", "team:ship", { rows: 8 }], ["grok 1.0.116", "imagine"], ["grok 1.0.116", "comp"], ["grok 1.0.116", "New", { rows: 8 }],
    ...["grok 1.0.116", "omp 18.14.0", "gemini 0.74.1", "gjc 0.23.4"].map((of) => [of, LONG, { columns: 46 }] as const), ...["New", "start", "comp", "go", "audit", "aud", "Deploy", "deploy", "dep", "port", "ralplan", "deep-interview", "claude-api"].flatMap((name) => [["gjc 0.23.4", name], ["gjc 0.23.4", name, { isElsewhere: true }]] as const), ["gjc 0.23.4", "start", { lead: "\n" }], ["gjc 0.23.4", "frobnicate", { status: "working" }],
    ["omp 18.14.0", "start"], ["omp 18.14.0", "start", { lead: " " }], ["omp 18.14.0", "compact", { lead: "\n", late: 2 }], ["grok 1.0.116", "compact", { lead: " " }], ["grok 1.0.116", "save", { lead: "\n" }], ["omp 18.14.0", "port", { late: 5 }], ["omp 18.14.0", "load", { late: 5 }], ["omp 19.4.5", "frobnicate"], ...["start", "bug", "compact", "exit", "comp", "summ", "New", "frobnicate"].map((name) => ["gemini 0.74.1", name] as const), ["gemini 0.74.1", "run", { late: 5 }],
    ["muse 1.5.5", "test"], ["muse 1.5.5", "test", { late: 5 }], ["muse 1.5.5", "clear"], ["muse 1.5.5", "New"], ["muse 1.5.5", "frobnicate", { opens: false }],
  ] as readonly (readonly [string, string, Partial<How>?])[]).map(([of, name, more]): [[string, string], How] => [[of, name], { ...USUAL, ...more }]) });
}), 40_000);

it("sends a message that ends in a word like a command as it was written, where Grok would make the nearest one of it (#8962)", () => atHome(async () => {
  // what a file here adds goes on with words too, but has no list of those
  const its = [...GROK, { names: [UNREAD], what: "Do it", args: true as const }], words = [...LACKS, "etc", "shop", ...its.flatMap(({ names }) => names)], view = { columns: 100, rows: 40, over: ["Fix the login"] };
  await fc.assert(fc.asyncProperty(fc.constantFrom(...Object.keys(PROGRAMS)), fc.constantFrom("What is in", "Fix this:\nit reads", "Look at a/b and"), fc.constantFrom(...words), fc.boolean(), async (of, begins, word, isElsewhere) => {
    const drawing = DRAWINGS.find((one) => `${one.agent} ${one.of}` === of)!, text = `${begins} /${word}`, takesWords = drawing.agent === "grok" && GROK.some(({ names, args }) => args && names.includes(word));
    let line = "", went: string | undefined, seen = 0;
    const { talk, typed } = pane(drawing.agent, () => {
      for (const input of typed.slice(seen)) {
        if ("text" in input) line = input.text;
        else if ("key" in input && line) {
          const isShut = /\s$/.test(line), [taken] = drawing.agent === "grok" && !isShut ? found(word, { its }, false) : [], as = taken ? line.replace(/[^/]*$/, () => taken.name) : line;
          // what goes on with words is only written down, and behind that and a blank stands the list of those, of which Enter sends the first
          if (taken?.of.args) line = `${as} `; else [went, line] = [`${as}${isShut && takesWords ? "first" : ""}`, ""];
        }
      }
      seen = typed.length;
      return drawn(drawing, went ? { ...view, over: [...view.over, ...went.split("\n")] } : view, line ? { paste: line } : undefined);
    }, () => ({ status: went ? "working" : "idle", mark: went ? "2" : "1" }), undefined, { key: 0, look: 0, ...isElsewhere && { there: "/srv/shop" } });
    const { result } = await inNoTime(() => talk.message("p", { request: crypto.randomUUID(), text, files: [], conversation: null }));
    expect([of, went?.trimEnd(), result]).toEqual([of, takesWords ? undefined : text, takesWords ? "unclear" : "delivered"]);
  }), { numRuns: 200, examples: [...["app", "save", "etc", "compact", "model", "docs", UNREAD].map((word): [string, string, string, boolean] => ["grok 1.0.116", "What is in", word, false]), ["pi 1.4.0", "What is in", "app", true]] });
}), 30_000);
