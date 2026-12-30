import { describe, expect, it } from "bun:test";
import type { ConversationTurn } from "./protocol.ts";
import { conversationTurnAnchor, matchSnippet, searchableText, searchPattern, searchTurns } from "./conversation-search.ts";

const user = (text: string, ts: string | null = "2026-10-01T00:00:00Z"): ConversationTurn => ({ role: "user", ts, parts: [{ kind: "text", text }] });

describe("searchPattern", () => {
  it("matches the words in order across any whitespace, case ignored, every character literal", () => {
    const pattern = searchPattern("  Deploy   script ")!;
    expect(pattern.test("the deploy\n\tSCRIPT failed")).toBe(true);
    expect(pattern.test("the script deploy")).toBe(false);
    expect(searchPattern("a.b (c)? [d] {e} | f\\g /h ^$*+")!.test("x a.b (c)? [d] {e} | f\\g /h ^$*+ y")).toBe(true);
    expect(searchPattern("a.b")!.test("axb")).toBe(false);
    expect(searchPattern("ÉCOLE")!.test("l'école")).toBe(true);
    expect(searchPattern("   ")).toBeNull();
    expect(searchPattern("")).toBeNull();
  });
});

describe("searchableText", () => {
  it("reads the user's words and the agent's answers, never its tools, thinking or progress notes", () => {
    const turn: ConversationTurn = { role: "assistant", ts: null, parts: [
      { kind: "thinking", text: "secret plan" },
      { kind: "text", text: "Looking at the plan.", phase: "commentary" },
      { kind: "tool", name: "Bash", summary: "plan", input: "cat plan", output: "plan output" },
      { kind: "text", text: "The plan is done." },
      { kind: "text", text: "Final word.", phase: "final_answer" },
    ] };
    expect(searchableText(turn)).toBe("The plan is done.\n\nFinal word.");
    expect(searchableText({ role: "user", ts: null, parts: [{ kind: "text", text: "one" }, { kind: "image", media_type: "image/png", ref: "r" }, { kind: "text", text: "two" }] })).toBe("one\n\ntwo");
  });

  it("reads an answer's words as the chat draws them, without its Markdown marks", () => {
    const answer = "## Done\n\n- **`POST /payments`** replays the [stored](https://example.com/a) response.\n2. A `snake_case_name` stays.\n> quoted\n```ts\nconst a = 1;\n```";
    expect(searchableText({ role: "assistant", ts: null, parts: [{ kind: "text", text: answer }] }))
      .toBe("Done\n\nPOST /payments replays the stored response.\nA snake_case_name stays.\nquoted\n\nconst a = 1;\n");
    expect(searchPattern("payments replays the stored")!.test(searchableText({ role: "assistant", ts: null, parts: [{ kind: "text", text: answer }] }))).toBe(true);
  });

  it("finds literal code inside a fence and still searches prose by its visible words", () => {
    const code = ["# build instructions", "total = value ** 2", "echo `date`", "[spec](build.md)"];
    const turn = user(["**Before**", "````sh", ...code, "```", "````", "[After](next.md)"].join("\n"));
    for (const query of [...code, "```"]) {
      const matches = searchTurns([turn], searchPattern(query)!);
      expect(matches).toHaveLength(1);
      expect(matches[0]!.match).toBe(query);
    }
    expect(searchableText(turn)).toBe(["Before", "", ...code, "```", "", "After"].join("\n"));
    expect(searchableText(user("~~~sh\n**2**\n```\n~~~\n**done**"))).toBe("\n**2**\n```\n\ndone");
    expect(searchableText(user("  ```sh\r\n  # still typing"))).toContain("# still typing");
  });

  it("resumes prose search after a tab-indented closing fence", () => {
    const text = "```\n# literal\n\t```\n[After](next.md) done";
    expect(searchableText(user(text))).toBe("\n# literal\n\nAfter done");
  });

  it("reads a link as its label wherever the pattern it replaced did", () => {
    const was = (text: string): string => text.replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1");
    const marks = ["[", "]", "(", ")", "!", "\n", "a"];
    const differ: string[] = [];
    const check = (text: string): void => { if (searchableText(user(text)) !== was(text)) differ.push(text); };
    const every = (text: string): void => {
      check(text);
      if (text.length < 6) for (const mark of marks) every(text + mark);
    };
    every("");
    let seed = 1;
    const next = (below: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >>> 16) % below;
    };
    for (let count = 0; count < 20_000; count++) check(Array.from({ length: 8 + next(33) }, () => marks[next(marks.length)]).join(""));
    expect(differ).toEqual([]);
    expect(searchableText(user("see ![a [b](c) and [d](e)(f) [g]\n(h) [i](j\n) ![](k)![l](m)"))).toBe("see a [b and d(f) [g]\n(h) [i](j\n) l");
  });

  it("reads a long line of brackets that never close in one pass", () => {
    // read as a pattern, 20,000 such characters took 0.4 s and twice as many four times that: these
    // lines of 200,000 took from 4 to 36 s each, and in one pass they take a few milliseconds.
    // The timeout is the bound: a test that returns after it has failed
    for (const line of ["[".repeat(200_000), `${"[".repeat(200_000)}]`, "![".repeat(100_000), "[a](".repeat(50_000)]) {
      expect(searchableText(user(line)) === line).toBe(true);
      expect(searchTurns([user(`needle ${line}`)], searchPattern("needle")!)).toHaveLength(1);
    }
  }, 5_000);
});

describe("matchSnippet", () => {
  it("keeps the words around the match, cut with an ellipsis, whitespace as single spaces", () => {
    const text = `${"lead ".repeat(40)}the needle\n\nin  the ${"tail ".repeat(60)}`;
    const snippet = matchSnippet(text, searchPattern("needle")!)!;
    expect(snippet.match).toBe("needle");
    expect(snippet.before.startsWith("…")).toBe(true);
    expect(snippet.before.endsWith("the ")).toBe(true);
    expect(snippet.before.length).toBeLessThanOrEqual(33);
    expect(snippet.before).toMatch(/^…(?:lead )+the $/);
    expect(snippet.after).toMatch(/^ in the (?:tail )*tail…$/);
    expect(snippet.after.startsWith(" in the tail")).toBe(true);
    expect(snippet.after.endsWith("…")).toBe(true);
    expect(snippet.after.length).toBeLessThanOrEqual(161);
    expect(matchSnippet("needle", searchPattern("needle")!)).toEqual({ before: "", match: "needle", after: "" });
    expect(matchSnippet("hay", searchPattern("needle")!)).toBeNull();
  });

  it("never cuts a character made of two code units in half", () => {
    const emoji = "😀".repeat(100);
    for (const text of [`${emoji}needle${emoji}`, `${emoji}a needle${emoji}`, `${emoji}${" ".repeat(200)}a needle ${" ".repeat(400)}${emoji}`]) {
      const snippet = matchSnippet(text, searchPattern("needle")!)!;
      for (const side of [snippet.before, snippet.after]) expect(side.replaceAll("…", "")).toMatch(/^(?:😀| |a)*$/u);
    }
  });
});

describe("searchTurns", () => {
  it("lists each matching turn once, newest first, named as the chat names its rows", () => {
    const turns = [user("fix the build"), { role: "assistant", ts: "2026-10-01T00:00:01Z", parts: [{ kind: "text", text: "The build is fixed. The build passes." }] } satisfies ConversationTurn, user("thanks")];
    expect(searchTurns(turns, searchPattern("build")!)).toEqual([
      { turn: "assistant|2026-10-01T00:00:01Z|text|The build is fixed. The build passes.", role: "assistant", ts: "2026-10-01T00:00:01Z", text_digest: expect.any(String), before: "The ", match: "build", after: " is fixed. The build passes." },
      { turn: "user|2026-10-01T00:00:00Z|text|fix the build", role: "user", ts: "2026-10-01T00:00:00Z", text_digest: expect.any(String), before: "fix the ", match: "build", after: "" },
    ]);
  });

  it("keeps the Codex prompt's anchor when an inline picture is paired with its file", () => {
    const pictured = (ref: string): ConversationTurn => ({ ...user("deploy", null), parts: [
      { kind: "image", media_type: "image/png", ref }, { kind: "text", text: "deploy" },
    ] });
    for (const ref of ["codex-inline", "codex-file"]) expect(conversationTurnAnchor(pictured(ref))).toBe("user||text|deploy");
    expect(conversationTurnAnchor(pictured("claude:u1:0"))).not.toBe(conversationTurnAnchor(pictured("claude:u2:0")));
  });

  it("distinguishes turns with the same opening and snippet by the full text", () => {
    const shared = `${"x".repeat(90)} needle ${"y".repeat(170)}`;
    const [later, earlier] = searchTurns([user(shared + "a", null), user(shared + "b", null)], /needle/);
    expect(later!.turn).toBe(earlier!.turn);
    expect(later!.text_digest).not.toBe(earlier!.text_digest);
  });

  it("reports the Hermes row where the match starts, including across two parts", () => {
    const turn: ConversationTurn = { role: "assistant", ts: null, text_rows: [101, 102], parts: [
      { kind: "text", text: "deploy" }, { kind: "text", text: "script" },
    ] };
    expect(searchTurns([turn], /script/)[0]?.row).toBe(102);
    expect(searchTurns([turn], searchPattern("deploy script")!)[0]?.row).toBe(101);
  });
});
