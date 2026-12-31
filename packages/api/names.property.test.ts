import { expect, it } from "bun:test";
import { fc } from "../protocol/property.test-helpers.ts";
import { Names } from "./names.ts";
import type { Found } from "./runtime.ts";

const titled = (title: string, folder: string): string => new Names().of([{ kind: "pane", id: "a", agent: { id: "newcomer", name: "Newcomer" }, status: "working", folder, given: null, titled: title, terminal: "1" } as Found], [])[0]!.title;
/** A folder as somebody calls one: with blanks, with what looks like the end of a file, and with signs that mean something in a pattern. */
const part = fc.array(fc.constantFrom("shots", ".png", " ", "backup", "(old)", "+", "[1]", "내 사진", "$1", "a.b", "me@home"), { minLength: 1, maxLength: 4 }).map((all) => all.join("").trim()).filter((name) => name !== "" && !/^\.+$/.test(name)), folder = fc.array(part, { minLength: 1, maxLength: 3 }).map((all) => `/srv/${all.join("/")}`);
/** How a message names its files: behind its words, as each agent takes them, and before them as the Ovis before this one had it. */
const FORMS: readonly ((path: string, words: string) => string)[] = [(path, words) => `${words} ${path}`, (path, words) => `${words} @${path}`, (path, words) => `${words} @"${path}"`, (path, words) => `${words} Image 1: ${path}`, (path, words) => `${words} Image 12: @${path}`, (path, words) => `@${path} ${words}`];
const kept = fc.constantFrom("0a1b2c3d-shot.png", "0a1b2c3d-notes.pdf", "ffffffff-내_사진.heic", "paste-20261104-101500-0a1b2c3d.png"), words = fc.constantFrom("", "Fix the footer", "환불 버튼을", "What is this?", "Look at a.png");

it("keeps no part of a file that went along in what a conversation is called, whatever the folder for them is called, and all of one that somebody writes about (#3134)", () => {
  const before = process.env["OVIS_PASTE_DIR"];
  try {
    fc.assert(fc.property(folder, kept, fc.nat(FORMS.length - 1), words, fc.boolean(), (folder, name, form, words, isTheirs) => {
      process.env["OVIS_PASTE_DIR"] = folder;
      expect(titled(FORMS[form]!(`${folder}/${name}`, words).trim(), "/home/sam/shop")).toBe(words || "shop");
      // one of the person's own in there, which nobody sent along
      const about = `Read ${folder}/plan.md${isTheirs ? "" : ` and ${folder}/2026-shot.png`}`;
      expect(titled(about, "/home/sam/shop")).toBe(about);
    }), { examples: [["/tmp/shots.png backup", "0a1b2c3d-shot.png", 3, "", true], ["/tmp/shots.png backup", "0a1b2c3d-notes.pdf", 0, "Fix the footer", true], ["/tmp/shots.png backup", "paste-20261104-101500-0a1b2c3d.png", 5, "Fix the footer", true]] });
  } finally { if (before === undefined) delete process.env["OVIS_PASTE_DIR"]; else process.env["OVIS_PASTE_DIR"] = before; }
});
