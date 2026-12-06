import { describe, expect, it } from "bun:test";
import {
  countPasteLines,
  createPastedTextFile,
  LONG_PASTE_CHARS,
  LONG_PASTE_LINES,
  shouldAttachLongPaste,
} from "./composerLongPaste.ts";

describe("composerLongPaste", () => {
  it("counts lines across LF, CRLF, and CR line endings", () => {
    expect(countPasteLines("")).toBe(0);
    expect(countPasteLines("hello")).toBe(1);
    expect(countPasteLines("a\nb\nc")).toBe(3);
    expect(countPasteLines("a\r\nb\r\nc")).toBe(3);
    expect(countPasteLines("a\rb\rc")).toBe(3);
  });

  it("triggers attachment at the character or line threshold and ignores whitespace-only pastes", () => {
    expect(shouldAttachLongPaste("short text")).toBe(false);
    expect(shouldAttachLongPaste(" ".repeat(LONG_PASTE_CHARS + 50))).toBe(false);
    expect(shouldAttachLongPaste("\n".repeat(LONG_PASTE_LINES + 10))).toBe(false);
    expect(shouldAttachLongPaste("a".repeat(LONG_PASTE_CHARS - 1))).toBe(false);
    expect(shouldAttachLongPaste("a".repeat(LONG_PASTE_CHARS))).toBe(true);

    const underLines = Array.from({ length: LONG_PASTE_LINES - 1 }, (_, i) => `line ${i}`).join("\n");
    const atLines = Array.from({ length: LONG_PASTE_LINES }, (_, i) => `line ${i}`).join("\n");
    expect(shouldAttachLongPaste(underLines)).toBe(false);
    expect(shouldAttachLongPaste(atLines)).toBe(true);
  });

  it("creates plain-text File objects with sequential filenames", async () => {
    const first = createPastedTextFile("hello world", 1);
    const second = createPastedTextFile("second paste", 2);
    expect(first.name).toBe("pasted-text.txt");
    expect(first.type.startsWith("text/plain")).toBe(true);
    expect(await first.text()).toBe("hello world");
    expect(second.name).toBe("pasted-text-2.txt");
  });
});
