import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { beforeCursor, clearSentHistory, cursorRow, echoed, rememberOnceEchoed, foldTyped, forgetTyped, noteTyped, screenLines, rememberSent, SENT_HISTORY_LINE_MAX, SENT_HISTORY_MAX, SENT_HISTORY_STORAGE_KEY, sentHistory, setSentHistoryRecording, subscribeSentHistory, type TypedLine } from "./sentHistory.ts";

const fresh: TypedLine = { text: "", known: true };
const typeAll = (chunks: string[], secret = false): string[] => {
  let line = fresh;
  const ended: string[] = [];
  for (const chunk of chunks) {
    const folded = foldTyped(line, chunk, secret);
    line = folded.line;
    ended.push(...folded.ended);
  }
  return ended;
};

let records: Map<string, string>;
beforeEach(() => {
  records = new Map();
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => records.set(key, value),
    removeItem: (key: string) => records.delete(key),
  } } });
  setSentHistoryRecording(true);
});
afterEach(() => { Reflect.deleteProperty(globalThis, "window"); });

describe("sent history", () => {
  it("keeps lines newest first, once each, per PC", () => {
    rememberSent("pc-a", "ls");
    rememberSent("pc-a", "git status");
    rememberSent("pc-a", "ls  ");
    rememberSent("pc-b", "make");
    expect(sentHistory("pc-a")).toEqual(["ls", "git status"]);
    expect(sentHistory("pc-b")).toEqual(["make"]);
  });

  it(`keeps at most ${SENT_HISTORY_MAX} lines a PC, dropping the oldest`, () => {
    for (let index = 0; index < SENT_HISTORY_MAX + 5; index += 1) rememberSent("pc", `echo ${index}`);
    const lines = sentHistory("pc");
    expect(lines).toHaveLength(SENT_HISTORY_MAX);
    expect(lines[0]).toBe(`echo ${SENT_HISTORY_MAX + 4}`);
    expect(lines.at(-1)).toBe("echo 5");
  });

  it("never keeps a blank line, one starting with a space, an over-long one, or one shaped like an API key", () => {
    rememberSent("pc", "   ");
    rememberSent("pc", " export SECRET=hunter2");
    rememberSent("pc", "x".repeat(SENT_HISTORY_LINE_MAX + 1));
    rememberSent("pc", "export OPENAI_API_KEY=sk-proj-Abc123Def456Ghi789Jkl012Mno345");
    expect(sentHistory("pc")).toEqual([]);
  });

  it("keeps nothing while the key bar has no History key", () => {
    setSentHistoryRecording(false);
    rememberSent("pc", "ls");
    noteTyped("pc", "pc:w1:p1", "pwd\r", false, () => true);
    expect(sentHistory("pc")).toEqual([]);
  });

  it("clears one PC's lines and leaves the others", () => {
    rememberSent("pc-a", "ls");
    rememberSent("pc-b", "make");
    let told = 0;
    const stop = subscribeSentHistory(() => { told += 1; });
    clearSentHistory("pc-a");
    stop();
    expect(told).toBe(1);
    expect(sentHistory("pc-a")).toEqual([]);
    expect(sentHistory("pc-b")).toEqual(["make"]);
  });

  it("reads back what another tab wrote, and ignores a malformed record", () => {
    rememberSent("pc", "old");
    const before = sentHistory("pc");
    expect(sentHistory("pc")).toBe(before);
    records.set(SENT_HISTORY_STORAGE_KEY, JSON.stringify([{ machine: "pc", lines: ["ls", 3, "ls", "pwd"] }, { machine: 5 }]));
    expect(sentHistory("pc")).toEqual(["ls", "pwd"]);
    records.set(SENT_HISTORY_STORAGE_KEY, "{not json");
    expect(sentHistory("pc")).toEqual([]);
  });

});

describe("a line typed straight into the terminal", () => {
  it("is kept when Enter sends it, with Backspace, Ctrl+W and an IME commit applied", () => {
    expect(typeAll(["g", "i", "t", " ", "s", "t", "x", "\x7f", "\r"])).toEqual(["git st"]);
    expect(typeAll(["rm -rf build", "\x17", "dist\r"])).toEqual(["rm -rf dist"]);
    expect(typeAll(["echo ", "한글", "\r"])).toEqual(["echo 한글"]);
    expect(typeAll(["\x1b[200~npm test\x1b[201~", "\r"])).toEqual(["npm test"]);
  });

  it("is let go when an arrow, Tab or a multi-line paste may have changed it, until a fresh line", () => {
    expect(typeAll(["git ch", "\t", "\r"])).toEqual([]);
    expect(typeAll(["\x1b[A", "\r"])).toEqual([]);
    expect(typeAll(["\x1b[200~a\nb\x1b[201~", "\r"])).toEqual([]);
    // the same paste where the terminal does not bracket it: nothing of it is kept, the next line is
    expect(typeAll(["echo first\recho second", "\r", "ls\r"])).toEqual(["ls"]);
    expect(typeAll(["\x1b[A", "\r", "ls\r"])).toEqual(["ls"]);
    expect(typeAll(["\x1b[A", "\x15", "pwd\r"])).toEqual(["pwd"]);
    expect(typeAll(["oops", "\x03", "make\r"])).toEqual(["make"]);
  });

  it("is never kept while a password prompt shows, and the next line is", () => {
    expect(typeAll(["hunter2", "\r"], true)).toEqual([]);
    let line = foldTyped(fresh, "hunter2", true).line;
    line = foldTyped(line, "\r", true).line;
    expect(foldTyped(line, "ls\r", false).ended).toEqual(["ls"]);
  });

  it("goes to the PC's history from the typing path and the input line", () => {
    const shown = (): boolean => true;
    noteTyped("pc", "pc:w1:p1", "make test", false, shown);
    noteTyped("pc", "pc:w1:p1", "\r", false, shown);
    noteTyped("pc", "pc:w1:p2", "secret", true, shown);
    noteTyped("pc", "pc:w1:p2", "\r", true, shown);
    noteTyped("pc", "pc:w1:p3", "half typ", false, shown);
    forgetTyped("pc:w1:p3");
    rememberSent("pc", "from the line");
    noteTyped("pc", "pc:w1:p3", "\r", false, shown);
    expect(sentHistory("pc")).toEqual(["from the line", "make test"]);
  });

  it("keeps a typed line only when the terminal echoes it, so a password at a prompt not recognised is not kept", () => {
    // `su` in a Korean locale asks `암호:`, which the masked-prompt check does not know: typing is not secret
    const screen = { line: "암호: " };
    const shown = (line: string): boolean => screen.line.includes(line);
    noteTyped("pc", "pc:w1:p1", "hunter2", false, shown);
    noteTyped("pc", "pc:w1:p1", "\r", false, shown);
    screen.line = "$ git status";
    noteTyped("pc", "pc:w1:p1", "git status", false, shown);
    noteTyped("pc", "pc:w1:p1", "\r", false, shown);
    expect(sentHistory("pc")).toEqual(["git status"]);
  });
});

describe("a line echoed on the terminal", () => {
  it("is the text at the end of a line, after a prompt or a space, an input box's border allowed", () => {
    expect(echoed("user@pc:~$ git status", "git status")).toBe(true);
    expect(echoed("│ > fix the tests            │", "fix the tests")).toBe(true);
    expect(echoed("❯ make", "make")).toBe(true);
    expect(echoed("line one\nline two", "line two")).toBe(true);
    expect(echoed("$ git status", "first\ngit status")).toBe(true);
    // zsh's RPROMPT, a theme's clock or git status at the right end of the line
    expect(echoed("~/ovis main ❯ git status                      ✓ 10:42:13", "git status")).toBe(true);
  });

  it("reads the cursor's line up to the cursor, so a shell's grey suggestion or right-hand prompt is left out", () => {
    const rows = [{ text: "$ git st" + "atus --short     12:00", wrapped: false }];
    const buffer = { baseY: 0, cursorY: 0, cursorX: 8, getLine: (row: number) => rows[row] && { translateToString: (_trim?: boolean, start = 0, end?: number) => rows[row]!.text.slice(start, end), isWrapped: rows[row]!.wrapped } };
    expect(beforeCursor(buffer as never)).toBe("$ git st");
    expect(echoed(beforeCursor(buffer as never), "git st")).toBe(true);
  });

  it("is never a prompt's own words, nor text the prompt does not end in", () => {
    expect(echoed("[sudo] password for devswha:", "devswha")).toBe(false);
    expect(echoed("[sudo] password for devswha:", "word")).toBe(false);
    expect(echoed("암호: ", "hunter2")).toBe(false);
    expect(echoed("$ git statusx", "status")).toBe(false);
    expect(echoed("$ git status x", "git status")).toBe(false);
    expect(echoed("anything", "   ")).toBe(false);
  });

  it("reads the screen from its top to the cursor's line, joining wrapped rows", () => {
    const rows = [{ text: "$ echo a very long", wrapped: false }, { text: " command", wrapped: true }, { text: "a very long command", wrapped: false }, { text: "below the cursor", wrapped: false }];
    const buffer = { baseY: 0, cursorY: 2, getLine: (row: number) => rows[row] && { translateToString: () => rows[row]!.text, isWrapped: rows[row]!.wrapped } };
    expect(screenLines(buffer as never)).toEqual(["$ echo a very long command", "a very long command"]);
  });
});

describe("a line sent from the input line", () => {
  const fakeTerminal = (rows: string[]) => {
    const listeners = new Set<() => void>();
    return {
      rows,
      draw(next: string[]) { rows.splice(0, rows.length, ...next); for (const listener of listeners) listener(); },
      watching: () => listeners.size,
      buffer: { active: { baseY: 0, get cursorY() { return rows.length - 1; }, getLine: (row: number) => rows[row] === undefined ? undefined : { translateToString: () => rows[row]!, isWrapped: false } } },
      onWriteParsed(listener: () => void) { listeners.add(listener); return { dispose: () => { listeners.delete(listener); } }; },
    };
  };

  it("is kept once the terminal draws it echoed, and stops watching then", () => {
    const term = fakeTerminal(["$ "]);
    rememberOnceEchoed(term as never, "pc", "git status", cursorRow(term as never));
    expect(sentHistory("pc")).toEqual([]);
    term.draw(["$ git status", "On branch main", "$ "]);
    expect(sentHistory("pc")).toEqual(["git status"]);
    expect(term.watching()).toBe(0);
  });

  it("is not kept when sent at a password prompt not recognised as one, which never echoes it", () => {
    const term = fakeTerminal(["암호: "]);
    rememberOnceEchoed(term as never, "pc", "hunter2", cursorRow(term as never));
    term.draw(["암호: ", "su: 인증 실패", "$ "]);
    expect(sentHistory("pc")).toEqual([]);
  });

  it("never counts what the screen showed before the send, even the same text at a line's end", () => {
    const term = fakeTerminal(["$ git checkout main", "On branch main", "\uc554\ud638: "]);
    rememberOnceEchoed(term as never, "pc", "main", cursorRow(term as never));
    term.draw(["$ git checkout main", "On branch main", "\uc554\ud638: ", "$ "]);
    expect(sentHistory("pc")).toEqual([]);
  });
});
