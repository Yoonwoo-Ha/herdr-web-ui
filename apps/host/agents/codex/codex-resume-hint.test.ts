import { expect, it } from "bun:test";
import { codexResumeHint, codexResumeObservation, watchCodexResume } from "./codex-resume-hint.ts";

const id = "01a278a1-c871-7bd3-a2a7-56de00127cc1";
const expected = { pid: 456, time: 1700000000, threadId: id };
const b64 = (word: string) => Buffer.from(word).toString("base64");
const frame = (body: string) => `\x1b]7577;pid=456:time=1700000000:${body}:mac=${"0".repeat(64)}\x1b\\`;
const args = (...words: string[]) => frame(`argv=${words.map(b64).join(",")}`);
const report = args("/bin/codex", "resume", id);
const clear = frame("clear=1");
const get = () => codexResumeHint("pane", "t1");

it("preserves a process clear across pauses without blocking a non-reporting terminal", () => {
  const watch = watchCodexResume("pane", "t1");
  try {
    watch.reset();
    expect(codexResumeObservation("pane", "t1")).toBeUndefined();
    watch.feed(clear);
    watch.reset();
    expect(codexResumeObservation("pane", "t1")).toEqual({ ...expected, threadId: null });
    watch.feed(report);
    expect(get()).toEqual(expected);
    watch.reset();
    expect(codexResumeObservation("pane", "t1")).toBeUndefined();
  } finally { watch.close(); }
});

it("recognizes Codex resume frames across every split and never holds unrelated output", () => {
  const watch = watchCodexResume("pane", "t1");
  try {
    const withCwd = frame(`argv=${["/bin/codex", "resume", id, "--no-daemon"].map(b64).join(",")}:cwd=${b64("/원래 경로")}`);
    for (const text of [report, withCwd.slice(0, -2) + "\x07"]) {
      for (let cut = 1; cut < text.length; cut++) {
        watch.feed("ordinary\x1b[2J" + clear + text.slice(0, cut));
        expect(get()).toBeNull();
        watch.feed(text.slice(cut) + "\x1b]0;status\x07");
        expect(get()).toEqual(expected);
      }
    }
    const before = get();
    watch.feed("ordinary".repeat(140000));
    expect(get()).toBe(before);
    for (const char of clear) watch.feed(char);
    expect(get()).toBeNull();
    for (const char of report) watch.feed(char);
    expect(get()).toEqual(expected);
    expect(get()).not.toBe(before);
    const previous = get();
    watch.feed(report);
    expect(get()).not.toBe(previous);
  } finally { watch.close(); }
});

it("drops malformed, foreign, cancelled and oversized reports, and ignores nested strings", () => {
  const watch = watchCodexResume("pane", "t1");
  try {
    for (const invalid of [
      args("/bin/claude", "resume", id), args("/bin/codex", "fork", id), args("/bin/codex", "resume", "not a UUID"),
      args("/bin/codex", "resume", id, "--remote"), args("codex", "resume", id),
      report.replace("pid=456", "pid=0"), report.replace("time=1700000000", "time=1.1"),
      report.replace("time=1700000000", "time=9999999999"), args("/bin/codex.js", "resume", id),
      report.replace("argv=", "argv=!"), report.replace("mac=", "mac=x"),
      report.replace("mac=", "cwd=QQ==:mac="), report.replace("pid=456", "pid=456:pid=456"),
      report.slice(0, -2) + "\x18", report.slice(0, -2) + "\x1a",
      frame("argv=" + "x".repeat(10000) + report), frame("argv=" + "x".repeat(3000)),
    ]) {
      watch.feed(report);
      expect(get()).toEqual(expected);
      watch.feed(invalid);
      expect(get()).toBeNull();
    }
    for (const start of ["]0;title", "P", "^", "_", "X"]) {
      watch.feed(report + "\x1b" + start);
      watch.feed(clear);
      expect(get()).toBeNull();
      watch.feed("\x1b" + start);
      watch.feed(report + "\x1b\\");
      expect(get()).toBeNull();
    }
    watch.feed(report + "\x1b]7577;");
    expect(get()).toBeNull();
    watch.feed("x".repeat(1_000_000) + "\x07" + report);
    expect(get()).toEqual(expected);
  } finally { watch.close(); }
});

it("scopes the report to the current pane attachment, including reuse of an address", () => {
  const old = watchCodexResume("pane", "t1");
  old.feed(report);
  expect(codexResumeHint("other", "t1")).toBeNull();
  expect(codexResumeHint("pane", "t2")).toBeNull();
  const fresh = watchCodexResume("pane", "t1");
  expect(get()).toBeNull();
  fresh.feed(report);
  old.feed(clear);
  old.close();
  expect(get()).toEqual(expected);
  fresh.reset();
  expect(get()).toBeNull();
  fresh.feed(report);
  expect(get()).toEqual(expected);
  fresh.close();
  fresh.feed(report);
  expect(get()).toBeNull();
});
