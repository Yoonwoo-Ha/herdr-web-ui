import { describe, expect, it } from "bun:test";
import { MAX_OSC52_BYTES, parseOsc52 } from "./osc52.ts";

const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");

describe("parseOsc52", () => {
  it.each([
    ["decodes the system selection", `c;${b64("hello")}`, "hello"],
    ["decodes the primary selection", `p;${b64("hello")}`, "hello"],
    ["decodes the secondary selection", `s;${b64("hello")}`, "hello"],
    ["decodes UTF-8", `c;${b64("한글 paste 📋")}`, "한글 paste 📋"],
    ["accepts exactly the byte limit", `c;${b64("y".repeat(MAX_OSC52_BYTES))}`, "y".repeat(MAX_OSC52_BYTES)],
    ["ignores a clipboard query", "c;?", null],
    ["ignores an empty clipboard query", "c;", null],
    ["refuses a missing separator", "no-semicolon", null],
    ["refuses empty input", "", null],
    ["refuses invalid base64", "c;!!!not-base64!!!", null],
    ["refuses one byte over the limit", `c;${b64("x".repeat(MAX_OSC52_BYTES + 1))}`, null],
  ] as const)("%s", (_name, input, expected) => expect(parseOsc52(input)).toBe(expected));
});
