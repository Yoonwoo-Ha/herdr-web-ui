import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../../scripts/build-extension.ts";

const HERE = import.meta.dir, read = (file: string): string => readFileSync(join(HERE, file), "utf8");
interface Word { readonly message: string; readonly placeholders?: Record<string, { content: string }> }
const languages = readdirSync(join(HERE, "_locales")), words = new Map(languages.map((language) => [language, JSON.parse(read(`_locales/${language}/messages.json`)) as Record<string, Word>]));

test("each word stands in every language, and has the same given to it", () => {
  const shape = (all: Record<string, Word>): string[] => Object.entries(all).map(([name, { message, placeholders }]) => `${name} ${/\$GIVEN\$/.test(message)} ${JSON.stringify(placeholders ?? null)}`);
  expect(languages.toSorted()).toEqual(["en", "ja", "ko", "zh_CN"]);
  for (const [language, all] of words) expect([language, shape(all)]).toEqual([language, shape(words.get("en")!)]);
  // what is shown is told by its name, and Chrome shows nothing for one that is not there
  const used = [...read("window.ts").match(/^type Word = [^;]*;/m)![0].matchAll(/"([^"]+)"/g)].map(([, name]) => name!).filter((name) => name !== "unknown"), named = [...read("manifest.json").matchAll(/__MSG_(\w+)__/g)].map(([, name]) => name!);
  expect([...used, ...named, "public", "silent", "late", "extension", "ovis"].toSorted()).toEqual(Object.keys(words.get("en")!).toSorted());
});

test("it asks for no more rights than it had, makes no code of a text, and brings none from elsewhere", async () => {
  const { permissions, host_permissions: hosts, optional_permissions: optional, content_scripts: scripts, web_accessible_resources: open, content_security_policy: policy } = JSON.parse(read("manifest.json")) as Record<string, unknown>;
  // one more right that Chrome warns of has it turn the extension off until its person has said yes to that. It warns of nothing for `offscreen`
  expect([permissions, hosts, optional, scripts, open]).toEqual([["activeTab", "alarms", "debugger", "offscreen", "storage", "tabGroups"], undefined, undefined, undefined, undefined]);
  expect((policy as { extension_pages: string }).extension_pages).toStartWith("default-src 'none'; script-src 'self';");
  const to = mkdtempSync(join(tmpdir(), "ovis-extension-"));
  try {
    for (const file of await buildExtension(to)) expect([file, readFileSync(file, "utf8").match(/\beval\(|new Function|import\(["'`]https?:|importScripts/)]).toEqual([file, null]);
    expect(readdirSync(to).toSorted()).toEqual(["_locales", "icons", "manifest.json", "offscreen.html", "window.css", "window.html", "window.js", "worker.js"]);
  } finally { rmSync(to, { recursive: true, force: true }); }
});
