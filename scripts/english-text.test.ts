import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fail, read, repo } from "./source-scan.ts";

/**
 * git and GitHub text is in English, and so is the repository's Markdown: the docs, CHANGELOG.md and the fragments in
 * changelog.d. A doc names a translated string in English or by its key. Translations are the exception, listed here.
 */
const NOT_ENGLISH = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

const TRANSLATIONS: Record<string, string> = {
  "README.ja.md": "Japanese",
  "README.ko.md": "Korean",
  "README.zh-CN.md": "Simplified Chinese",
  "apps/mobile/store/ko.md": "Korean",
};

/** Each language's own name, as the links between the READMEs read: allowed in any file. */
const LANGUAGE_NAMES = ["简体中文", "日本語", "한국어"];

const OWN = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: repo, encoding: "utf8" }).stdout
  .split("\0").filter((file) => file !== "" && existsSync(join(repo, file)));
const MARKDOWN = OWN.filter((file) => file.endsWith(".md"));

function notEnglish(file: string, text: string): string[] {
  return text.split("\n").flatMap((line, at) => {
    const rest = LANGUAGE_NAMES.reduce((left, name) => left.replaceAll(name, ""), line);
    return NOT_ENGLISH.test(rest) ? [`${file}:${at + 1}`] : [];
  });
}

describe("English-only Markdown", () => {
  it("keeps the docs, CHANGELOG.md and changelog fragments in English", () => {
    fail(MARKDOWN.filter((file) => !(file in TRANSLATIONS)).flatMap((file) => notEnglish(file, read(file))),
      "Write the repository's Markdown in English: these lines have Hangul, CJK ideographs or kana. Name a translated string in English or by its key. A whole translated file goes in TRANSLATIONS in scripts/english-text.test.ts:");
  });

  it("lists only translations that exist and are still in their language", () => {
    fail(Object.keys(TRANSLATIONS).filter((file) => !OWN.includes(file) || notEnglish(file, read(file)).length === 0),
      "TRANSLATIONS in scripts/english-text.test.ts names files that are gone or no longer translated: take them out:");
  });

  it("tells English from Hangul, CJK ideographs and kana", () => {
    for (const line of ["reads 작업 중 on its badge", "ㅇㅇ", "作業中", "就绪", "キャンセル", "送信を保つ", "한국어 설명"]) {
      expect({ line, found: notEnglish("x.md", line) }).toEqual({ line, found: ["x.md:1"] });
    }
    for (const line of ["Café → naïve ✓ 🚀", "<a href=\"README.ko.md\">한국어</a> · <a href=\"README.ja.md\">日本語</a>", "「」、。"]) {
      expect({ line, found: notEnglish("x.md", line) }).toEqual({ line, found: [] });
    }
  });
});
