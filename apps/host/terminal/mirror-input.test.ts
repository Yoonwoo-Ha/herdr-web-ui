import { describe, expect, test } from "bun:test";
import { mirrorInput } from "./mirror-input.ts";

const agent = async () => "gjc";
const noAgent = async () => null;
const unreachable = async (): Promise<string | null> => { throw new Error("herdr did not answer"); };

describe("typing into a mirrored pane", () => {
  test("frames a multiline paste once for an agent, leaving it alone on a shell or a failed lookup (#290)", async () => {
    for (const raw of ["line one\rline two", "line one\r\rline three\r", "line one\nline two", "한\t글\r\n😀\r\nlast",
      "\x1b[31mline one\x1b[0m\rline two", "첫 줄\tcolumn\rsecond ✓"]) {
      const wrapped = `\x1b[200~${raw}\x1b[201~`;
      expect(await mirrorInput(raw, agent)).toBe(wrapped);
      expect(await mirrorInput(wrapped, agent)).toBe(wrapped);
      expect(await mirrorInput(raw, noAgent)).toBe(raw);
      expect(await mirrorInput(wrapped, noAgent)).toBe(wrapped);
    }
    expect(await mirrorInput("line one\rline two", unreachable)).toBe("line one\rline two");
  });

  test("keys and a line that ends in Enter go as they were typed, and herdr is not asked about them", async () => {
    let asked = 0;
    const counted = async () => { asked += 1; return "gjc"; };
    for (const typed of ["a", "한", "\r", "\x03", "\x1b", "\t", "\x1b[A", "\x1bOA", "echo a\r", "\r\r"]) {
      expect(await mirrorInput(typed, counted)).toBe(typed);
    }
    expect(asked).toBe(0);
  });

  test("raw terminal input is not validated here: a marker inside it goes as typed, as before", async () => {
    const raw = "line one\x1b[201~\rline two";
    expect(await mirrorInput(raw, agent)).toBe(raw);
    expect(await mirrorInput("\x1b[201~", agent)).toBe("\x1b[201~");
  });
});
