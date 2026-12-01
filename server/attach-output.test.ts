import { expect, it } from "bun:test";
import { AttachOutputTail, AttachReverseVideo, AttachStartupProbes } from "./attach-output.ts";

const teardown = "\x1b[?1049l\x1b[?25h\x1b[0 q";
const diagnostic = "herdr: server shut down: terminal attach taken over\r\n";

it("drops only the confirmed trailing diagnostic across every read boundary, keeping terminal modes", () => {
  const output = "pane output" + teardown + diagnostic;
  for (let cut = 1; cut < output.length; cut++) {
    const tail = new AttachOutputTail();
    expect(tail.push(output.slice(0, cut)) + tail.push(output.slice(cut)) + tail.flush(true)).toBe("pane output" + teardown);
  }
  const tail = new AttachOutputTail();
  expect([...output].map((byte) => tail.push(byte)).join("") + tail.flush(true)).toBe("pane output" + teardown);
});

it("preserves ordinary pane output, incomplete diagnostics and diagnostics without a takeover exit", () => {
  for (const output of [diagnostic, teardown + diagnostic + "more output", teardown + "herdr: another error", teardown + diagnostic, teardown + diagnostic + "\n".repeat(1000)]) {
    const tail = new AttachOutputTail();
    expect(tail.push(output) + tail.flush()).toBe(output);
  }
  const tail = new AttachOutputTail();
  expect(tail.push(teardown + "herdr: server shut down: term") + tail.flush(true)).toBe(teardown + "herdr: server shut down: term");
});

it("turns herdr's resolved reverse video on the default colours back into reverse video across every read boundary", () => {
  const input = "A\x1b[0;38;2;0;0;0;48;2;255;255;255m \x1b[0;39;49mB\x1b[0;1;38;2;0;0;0;48;2;255;255;255mC";
  const drawn = "A\x1b[0;7m \x1b[0;39;49mB\x1b[0;1;7mC";
  for (let cut = 0; cut <= input.length; cut++) {
    const reverse = new AttachReverseVideo();
    expect(reverse.push(input.slice(0, cut)) + reverse.push(input.slice(cut))).toBe(drawn);
  }
  const reverse = new AttachReverseVideo();
  expect([...input].map((char) => reverse.push(char)).join("")).toBe(drawn);
  expect(new AttachReverseVideo().push("\x1b[0;4:3;38;2;0;0;0;48;2;255;255;255mx")).toBe("\x1b[0;4:3;7mx");
});

it("gives back what a read left cut short when the attach ends, and holds no long sequence", () => {
  const reverse = new AttachReverseVideo();
  expect(reverse.push("ok\x1b[12;")).toBe("ok");
  expect(reverse.flush()).toBe("\x1b[12;");
  expect(reverse.flush()).toBe("");
  const long = `\x1b[${"1;".repeat(40)}`;
  expect(new AttachReverseVideo().push(long)).toBe(long);
});

it("leaves every other colour as herdr wrote it", () => {
  for (const input of [
    "\x1b[0;38;2;0;0;0;48;5;1mx", // reverse video on red: black is the default background herdr resolved, the red is the program's
    "\x1b[0;38;5;1;48;2;255;255;255mx",
    "\x1b[0;38;2;255;255;255;48;2;0;0;0mx",
    "\x1b[0;38;2;0;0;0mx\x1b[48;2;255;255;255my",
    "\x1b[48;2;38;2;0;0;0;48;2;255;255;255mx", // a red of 38, not a foreground
  ]) expect(new AttachReverseVideo().push(input)).toBe(input);
});

const PREAMBLE = /^(?:\x1b\[(?:\?[\d;]+[hl]|\d* q))*(?:\x1b(?:\[(?:\?[\d;]*|\d+ ?| )?)?)?$/;

function feed(probes: AttachStartupProbes, reads: string[]): { output: string; replies: string } {
  let output = "";
  let replies = "";
  for (const read of reads) {
    const before = output;
    const taken = probes.take(read, (text) => PREAMBLE.test(before + text));
    output += taken.output;
    replies += taken.replies;
  }
  return { output: output + probes.flush(), replies };
}

it("answers herdr's startup probes and keeps them out of the output across every read boundary", () => {
  const input = "\x1b[?1049h\x1b[?1016$p\x1b[cpane\x1b[?1049l";
  for (let cut = 1; cut < input.length; cut++) {
    expect(feed(new AttachStartupProbes(), [input.slice(0, cut), input.slice(cut)]))
      .toEqual({ output: "\x1b[?1049hpane\x1b[?1049l", replies: "\x1b[?1016;4$y\x1b[?1;2c" });
  }
});

it("leaves everything from the first real output on alone, in the same read too", () => {
  for (const input of ["pane\x1b[c", "\x1b[?1049hpane\x1b[?1016$p", "\x1b[?1004h\x1b[0c", "text\x1b[?10"]) {
    expect(feed(new AttachStartupProbes(), [input])).toEqual({ output: input, replies: "" });
  }
});

it("returns a held start that never became a probe", () => {
  const probes = new AttachStartupProbes();
  expect(probes.take("\x1b[?1049h\x1b[?10", (text) => PREAMBLE.test(text))).toEqual({ output: "\x1b[?1049h", replies: "" });
  expect(probes.flush() + probes.flush()).toBe("\x1b[?10");
});
