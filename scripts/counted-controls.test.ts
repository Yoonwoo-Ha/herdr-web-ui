import { describe, expect, it } from "bun:test";
import * as ts from "typescript/ast";
import { KEY_BAR_KEYS } from "../packages/terminal/keyBar.ts";
import { CONTROL_NAMES, DONE, PRESSED, SHOWN, VIEWS } from "../packages/wire/counted.ts";
import { fail, files, isTestCode, lineOf, read } from "./source-scan.ts";
import { parseSourceFile } from "./ts-api.ts";

/**
 * Whatever somebody can press or write in on the screens is counted by a name (packages/wire/counted.ts), so that what
 * nobody needs can be told from what nobody measured.
 */
const CLIENT = "apps/web/client/", code = files(`${CLIENT}**/*.{ts,tsx}`).filter((file) => !isTestCode(file));

/**
 * How many of a file's buttons, links and fields have no name on purpose: they close or take back what is open, are a field
 * that a counted button sends, are told as a setting (settings-told.ts), or are the inside of a component that is given the name.
 */
const UNNAMED: Readonly<Record<string, number>> = {
  "asks-card.tsx": 1, "box/boxes.tsx": 2, "box/browser-asks.tsx": 2, "box/browser-file.tsx": 3, "box/browser-pick.tsx": 1, "box/browser.tsx": 3, "box/changes.tsx": 1, "box/file.tsx": 3,
  "box/find-bar.tsx": 1, "box/folder.tsx": 3, "box/line-notes.tsx": 3, "box/rail.tsx": 1, "box/typed.tsx": 1, "box/web.tsx": 1, "broken.tsx": 1, "chat/aside.tsx": 3, "chat/chat.tsx": 1,
  "chat/entries.tsx": 2, "chat/hands.tsx": 1, "chat/markdown.tsx": 2, "chat/notes.tsx": 1, "chat/opened.tsx": 1, "chat/passage.tsx": 2, "chat/stage.tsx": 1, "composer.tsx": 6, "count.tsx": 3,
  "door.tsx": 8, "first.tsx": 20, "key-bar-editor.tsx": 1, "key-bar-new.tsx": 4, "keyed.tsx": 1, "left.tsx": 1, "main.tsx": 2, "menu.tsx": 1, "more.tsx": 2, "move.tsx": 5, "new.tsx": 4,
  "note.tsx": 2, "notice.tsx": 1, "own-chrome.tsx": 2, "parts.tsx": 1, "picker.tsx": 1, "pull-card.tsx": 1, "pull-window.tsx": 2, "pull.tsx": 2, "rename.tsx": 2, "screens/box.tsx": 1,
  "screens/collie-window.tsx": 5, "screens/file-page.tsx": 1, "screens/head.tsx": 1, "screens/list.tsx": 1, "screens/over.tsx": 1, "screens/pane.tsx": 1, "screens/split.tsx": 1,
  "screens/tabs.tsx": 2, "screens/talks.tsx": 1, "settings-account.tsx": 1, "settings-accounts.tsx": 2, "settings-agents.tsx": 6, "settings-connect-dialog.tsx": 4, "settings-connect.tsx": 1,
  "settings-devices.tsx": 2, "settings-groups.tsx": 5, "settings-parts.tsx": 7, "settings-screen.tsx": 8, "settings-shortcuts.tsx": 3, "settings-ssh.tsx": 1, "settings-theme-files.tsx": 3,
  "sheet.tsx": 1, "signin.tsx": 1, "stopped.tsx": 2, "sure.tsx": 1, "terminal/bar.tsx": 1, "terminal/face.tsx": 6, "terminal/find.tsx": 1, "terminal/lines.tsx": 3, "terminal/marks.tsx": 1,
  "unsent.tsx": 1,
};
/** What these draw over the page is the page's own, and never of the pane of another PC. */
const OWN_PORTALS: Readonly<Record<string, number>> = {
  "agent-choice.tsx": 1, "limits.tsx": 2, "link-tip.tsx": 1, "load.tsx": 1, "over-dialog.tsx": 1, "settings-agents.tsx": 1, "settings-parts.tsx": 2, "sheet.tsx": 1, "toast.tsx": 1, "updates.tsx": 1,
};

const PRESSABLE = new Set(["a", "button", "input", "select", "summary", "textarea"]);
/** What gives an element its name: `use`, or what calls it. */
const NAMES = /\b(?:use|views|countsAs|linkUse)\(/;

/** The elements of a file that somebody presses or writes in and that have no name, each with its line. */
function unnamed(file: string): string[] {
  const text = read(file), source = parseSourceFile(file, text, ts.ScriptKind.TSX), found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source), all = [...node.attributes.properties], attributes = all.filter(ts.isJsxAttribute).map((one) => one.name.getText(source));
      const spread = all.filter((one) => ts.isJsxSpreadAttribute(one)).map((one) => one.expression.getText(source));
      if (/^[a-z]/.test(tag) && (PRESSABLE.has(tag) || attributes.includes("onClick")) && !spread.some((from) => NAMES.test(from))) found.push(`${file}:${lineOf(text, node.getStart(source))}: <${tag}> ${node.getText(source).replace(/\s+/g, " ").slice(0, 120)}`);
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}
const short = (file: string): string => file.slice(CLIENT.length);

describe("what somebody can press or write in", () => {
  it("has a name by which it is counted, or is known to have none", () => {
    const all = code.filter((file) => file.endsWith(".tsx")).map((file) => [short(file), unnamed(file)] as const).filter(([file, those]) => those.length !== (UNNAMED[file] ?? 0));
    fail(all.map(([file, those]) => `${file}: ${those.length} without a name, ${UNNAMED[file] ?? 0} known\n    ${those.join("\n    ")}`),
      'Give a new control a name of its own in packages/wire/counted.ts and `{...use("part_control")}`. One that only closes or cancels, or is counted as something else, has none: say so with the number of its file in UNNAMED.');
  });

  it("is there for every name", () => {
    const text = code.map(read).join("\n"), written = new Set([...text.matchAll(/["'`]([A-Za-z][\w-]*)["'`]/g)].map(([, name]) => name!));
    // those that end with what the code has at hand, of which each is a name: another one does not compile
    const begun = [...new Set([...text.matchAll(/`([a-z]+_(?:[a-z]+_)*)\$\{/g)].map(([, begin]) => begin!))], names: readonly string[] = [...PRESSED, ...CONTROL_NAMES];
    expect(begun).toContain("key_");
    const isThere = (name: string): boolean => written.has(name) || begun.some((begin) => name.startsWith(begin));
    fail(names.filter((name) => !isThere(name)), "No control of the client has these names of packages/wire/counted.ts: take them out, or give them back:");
    const shown = new Set([...text.matchAll(/(?:\b(?:shows|wasShown)\(|\bis=)"(\w+)"/g), ...[...text.matchAll(/\bis=\{([^}]*)\}/g)].flatMap(([, from]) => [...from!.matchAll(/"(\w+)"/g)])].map(([, name]) => name!));
    fail(SHOWN.filter((name) => !shown.has(name) && !begun.some((begin) => name.startsWith(begin))), "Nothing of the client is told as shown by these names of packages/wire/counted.ts:");
  });

  it("has a name as a shortcut, as a key of the bar and as a page of the settings", () => {
    const inside = (file: string, all: RegExp, each: RegExp): string[] => [...all.exec(read(`${CLIENT}${file}`))![1]!.matchAll(each)].map(([, name]) => name!);
    const named = (part: string): string[] => CONTROL_NAMES.filter((name) => name.startsWith(part)).map((name) => name.slice(part.length)).sort();
    expect(named("key_")).toEqual(inside("keys.ts", /export const KEYS = \{([\s\S]*?)\n\} as const/, /(\w+): \[/g).sort());
    expect(named("page_")).toEqual([...inside("words/settings/en.ts", / groups: \{([^}]*)\}/, /(\w+): "/g), "account", "key-bar"].sort());
    expect(KEY_BAR_KEYS.filter((key) => !named("bar_").includes(key))).toEqual([]);
  });

  it("stands for one thing", () => {
    const all: readonly string[] = [...DONE, ...PRESSED, ...CONTROL_NAMES, ...VIEWS];
    expect(all.filter((name, at) => all.indexOf(name) !== at)).toEqual([]);
  });

  it("says whose it is wherever on the page it is drawn", () => {
    const own = code.filter((file) => file.endsWith(".tsx")).map((file) => [short(file), [...read(file).matchAll(/<\w+\.Portal(?! \{\.\.\.whose\})/g)].length] as const).filter(([file, number]) => number !== (OWN_PORTALS[file] ?? 0));
    fail(own.map(([file, number]) => `${file}: ${number}, ${OWN_PORTALS[file] ?? 0} known`), "What a pane draws elsewhere on the page has `{...whose}` (useWhose of used.ts) on its portal, so that nothing of another PC is counted. For what is the page's own, put the number in OWN_PORTALS:");
  });
});
