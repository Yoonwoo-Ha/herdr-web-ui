import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { JA } from "../apps/web/src/lib/i18n.ja.ts";
import { KO } from "../apps/web/src/lib/i18n.ko.ts";
import { ZH } from "../apps/web/src/lib/i18n.zh.ts";
import { fail, lineOf, read, repo } from "./source-scan.ts";

/**
 * The repository's files as GitHub will show them: tracked or new and not ignored, and still on disk. Released notes
 * keep the words they shipped with, fixtures hold what another program wrote, and the notices quote other projects.
 */
const NOT_DOCS = /^(?:CHANGELOG\.md|changelog\.d\/|release-summaries|THIRD_PARTY_NOTICES\.md)|(?:^|\/)fixtures\//;
const OWN = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: repo, encoding: "utf8" }).stdout
  .split("\n").filter((file) => file !== "" && existsSync(join(repo, file)));
const OWN_FILES = new Set(OWN);
const OWN_FOLDERS = new Set(OWN.flatMap((file) => file.split("/").slice(0, -1).map((_, at, parts) => parts.slice(0, at + 1).join("/"))));
const DOCS = OWN.filter((file) => file.endsWith(".md") && !NOT_DOCS.test(file));
const SITE_PAGES = OWN.filter((file) => file.startsWith("ovis-site/") && file.endsWith(".html"));

const CODE_SPAN = /(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g;

/** Fenced blocks blanked out, line breaks kept so lines still count. */
function unfenced(text: string): string {
  let fence: string | null = null;
  return text.split("\n").map((line) => {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== null) {
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      return "";
    }
    if (marker !== undefined) {
      fence = marker;
      return "";
    }
    return line;
  }).join("\n");
}

/** Fenced blocks and code spans blanked out, line breaks kept so lines still count: a path in code is no link. */
function prose(text: string): string {
  return unfenced(text).split("\n").map((line) => line.replace(CODE_SPAN, (span) => " ".repeat(span.length))).join("\n");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", rarr: "→", nbsp: " ", "#39": "'" };
const decode = (text: string): string => text.replace(/&(amp|lt|gt|quot|rarr|nbsp|#39);/g, (_, entity: string) => ENTITIES[entity]!);

// a. A "Settings → X" path names a page the Settings dialog has --------------------------------------------------------

/**
 * The page names the Settings dialog shows, from its `label` (apps/web/src/components/SettingsDialog.tsx): a doc that sends
 * someone to a page by an old name (#5043 renamed several) leaves them looking for a page that is not there.
 */
function settingsLabels(): string[] {
  const body = /const label = \(id: SettingsPage\): string => t\(([^;]+)\);/.exec(read("apps/web/src/components/SettingsDialog.tsx"))?.[1] ?? "";
  return [...body.matchAll(/(?:\?|:) "([^"]+)"/g)].map((match) => match[1]!);
}
const LABELS = settingsLabels();
/** As the app shows a key: its translation, else the English before any `|context`. */
const shown = (key: string, dictionary?: Record<string, string>): string => dictionary?.[key] ?? key.split("|", 1)[0]!;
/** Each language's word for Settings, and the page names that language shows. */
const PAGE_NAMES: Record<string, string[]> = {
  Settings: LABELS.map((label) => shown(label)),
  설정: LABELS.map((label) => shown(label, KO)),
  設定: LABELS.map((label) => shown(label, JA)),
  设置: LABELS.map((label) => shown(label, ZH)),
};

/** Settings pages of other programs that the docs send people to, each with its program. */
const OTHER_PROGRAMS: Record<string, string> = {
  "Secrets and variables": "a GitHub repository's settings",
  Environments: "a GitHub repository's settings",
  Apps: "Windows' and Android's settings",
  General: "iOS's settings",
  Security: "Android's settings",
};

/**
 * "Settings → PCs & devices", "**Settings → About**", "<strong>설정 → 정보</strong>", "Settings > Terminal". Only a Latin
 * letter before the word makes it part of another word: Chinese and Japanese run on with no space ("扫描设置 → …").
 */
const SETTINGS_PATH = /(?<![A-Za-z0-9])(Settings|설정|設定|设置)\s*(?:→|›|>)\s*/gu;

/** A line as it reads: an i18n blob's `<` unescaped, tags and bold marks gone, entities decoded. */
const readable = (line: string): string => decode(line.replace(/\\u003c/g, "<").replace(/<[^>]+>/g, "")).replace(/\*\*/g, "");

/**
 * The Settings paths in a file whose first step is no page of the app, in the language of its word for Settings. A
 * Markdown code block is left out: it quotes what a program prints (the `ovis` command's own lines), which only that
 * program can change.
 */
function settingsPaths(file: string, text: string): string[] {
  return (file.endsWith(".md") ? prose(text) : text).split("\n").flatMap((raw, at) => {
    const line = readable(raw);
    return [...line.matchAll(SETTINGS_PATH)].flatMap((match) => {
      const rest = line.slice(match.index + match[0].length);
      // "System Settings › Desktop & Dock" is macOS's; an arrow that ends a link's words ("[휴대폰 설정 →](…)") goes nowhere
      if (/System\s*$/.test(line.slice(0, match.index)) || rest === "" || /^[\])(]/.test(rest)) return [];
      const names = [...PAGE_NAMES[match[1]!]!, ...(match[1] === "Settings" ? Object.keys(OTHER_PROGRAMS) : [])];
      // a name ending in a Latin letter ends there ("About", not "Aboutness"); Korean and Japanese go on with particles
      const page = names.find((name) => rest.startsWith(name) && !(/[A-Za-z0-9]$/.test(name) && /^[A-Za-z0-9]/.test(rest.slice(name.length))));
      return page !== undefined ? [] : [`${file}:${at + 1}: ${match[0]}${rest.slice(0, 40).trim()}`];
    });
  });
}

/** Files the scan leaves out, each with why: text a store already has, which changes only with the next submission. */
const SETTINGS_LEFT_OUT: Record<string, string> = {
  "apps/mobile/store/android.md": "mirrors the Google Play listing text already submitted",
  "apps/mobile/store/ios.md": "mirrors the App Store listing text already submitted",
};

/** Paths that name a page the app no longer has on purpose, each with why. */
const OLD_NAMES: Record<string, { paths: string[]; why: string }> = {};
const oldName = (offender: string): boolean => {
  const file = offender.slice(0, offender.indexOf(":"));
  return OLD_NAMES[file]?.paths.some((path) => offender.includes(`: ${path}`)) === true;
};

describe("Settings paths in the docs", () => {
  const scanned = [...DOCS, ...SITE_PAGES].filter((file) => !(file in SETTINGS_LEFT_OUT));

  it("read the page names from the Settings dialog", () => {
    fail(LABELS.length >= 10 && LABELS.includes("About") ? [] : ["apps/web/src/components/SettingsDialog.tsx"],
      "This test reads the Settings pages' names from `const label = (id: SettingsPage): string => t(id === \"…\" ? \"…\" : …)` in apps/web/src/components/SettingsDialog.tsx; keep that shape, or point settingsLabels() in scripts/docs.test.ts at where the names went:");
  });

  // Someone following a doc looks for the page it names; a renamed page leaves them lost.
  it("name a page the Settings dialog has, in the language of the doc", () => {
    fail(scanned.flatMap((file) => settingsPaths(file, read(file))).filter((offender) => !oldName(offender)),
      `Name the Settings page as the app shows it (\`label\` in apps/web/src/components/SettingsDialog.tsx): ${PAGE_NAMES["Settings"]!.join(", ")}. In Korean, Japanese and Chinese use the app's own words (apps/web/src/lib/i18n.ko.ts, i18n.ja.ts, i18n.zh.ts): ${["설정", "設定", "设置"].map((word) => `${word} → ${PAGE_NAMES[word]!.join(" / ")}`).join("; ")}. A group or a button goes after the page (Settings → PCs & devices → Manage account). Another program's settings page goes in OTHER_PROGRAMS in scripts/docs.test.ts with its program:`);
  });

  it("leave out only files that exist, and old names still written", () => {
    fail(Object.keys(SETTINGS_LEFT_OUT).filter((file) => !OWN_FILES.has(file)), "SETTINGS_LEFT_OUT in scripts/docs.test.ts names files that are gone: take them out:");
    fail(Object.entries(OLD_NAMES).flatMap(([file, { paths }]) => {
      const found = OWN_FILES.has(file) ? settingsPaths(file, read(file)) : [];
      return paths.filter((path) => !found.some((offender) => offender.includes(`: ${path}`))).map((path) => `${file}: ${path}`);
    }), "OLD_NAMES in scripts/docs.test.ts lets these paths name a page the app no longer has, and the docs no longer write them: take them out:");
  });

  it("knows a page of the app from a page it does not have", () => {
    const found = (line: string) => settingsPaths("x.md", line).length;
    expect(found("Open **Settings → PCs & devices → Add a connection**.")).toBe(0);
    expect(found("Open **Settings → Devices and PCs**.")).toBe(1);
    expect(found("<strong>Settings → Phone &amp; devices</strong>")).toBe(1);
    expect(found("Settings > Terminal > Key bar")).toBe(0);
    expect(found("**설정 → 정보**에서 끕니다")).toBe(0);
    expect(found("**설정 → 기기와 PC**")).toBe(1);
    expect(found("用手机 App 扫描\\u003cstrong>设置 → 手机与设备\\u003c/strong>中的二维码")).toBe(1);
    expect(found("用手机 App 扫描\\u003cstrong>设置 → 电脑和设备\\u003c/strong>中的二维码")).toBe(0);
    expect(found("[휴대폰 설정 →](docs/guide.md#on-your-phone)")).toBe(0);
    expect(found("System Settings › Desktop & Dock")).toBe(0);
    expect(found("Settings → Secrets and variables → Actions")).toBe(0);
    expect(found("Settings → Aboutness")).toBe(1);
  });
});

// b. A relative link leads to a file that exists, and to a heading it has ----------------------------------------------

/** GitHub's anchor for a heading (github-slugger over its text): lower case, punctuation gone, each space a hyphen. */
function slug(heading: string): string {
  // Keep code-span contents literal so `<tag>` or `*` inside backticks is not stripped as HTML/emphasis,
  // while links wrapping a code span (`[`foo`](x.md)`) still unwrap to their label text.
  const codes: string[] = [];
  const held = heading.replace(CODE_SPAN, (span, ticks: string) => {
    const inner = span.slice(ticks.length, -ticks.length);
    const literal = inner.length >= 2 && inner.startsWith(" ") && inner.endsWith(" ") && /\S/.test(inner) ? inner.slice(1, -1) : inner;
    codes.push(literal);
    return `\u0000${codes.length - 1}\u0000`;
  });
  const text = held
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[`*]|~~/g, "")
    .replace(/\u0000(\d+)\u0000/g, (_, index: string) => codes[Number(index)]!)
    .trim();
  return text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replace(/ /g, "-");
}

const ATX = /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/;

/** The anchors of a Markdown file: each heading's slug (a repeat gets -1, -2 … as GitHub does) and each id or name it sets. */
function anchorsOf(text: string): Set<string> {
  const anchors = new Set<string>();
  const occurrences = new Map<string, number>();
  const add = (heading: string) => {
    const base = slug(heading);
    let name = base;
    while (occurrences.has(name)) {
      occurrences.set(base, occurrences.get(base)! + 1);
      name = `${base}-${occurrences.get(base)}`;
    }
    occurrences.set(name, 0);
    anchors.add(name);
  };
  const lines = unfenced(text).split("\n");
  // GitHub draws front matter as a table: its closing --- underlines nothing
  const frontMatter = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  lines.forEach((line, at) => {
    if (at <= frontMatter) return;
    const above = lines[at - 1] ?? "";
    const atx = ATX.exec(line);
    if (atx) add(atx[1]!);
    else if (/^ {0,3}(?:=+|-+)\s*$/.test(line) && at > frontMatter + 1 && /\S/.test(above) && !/^\s*(?:[-*+>|#]|\d+\.)/.test(above)) add(above);
  });
  for (const [, name] of text.matchAll(/\s(?:id|name)="([^"]+)"/g)) anchors.add(name!);
  return anchors;
}

const anchorCache = new Map<string, Set<string>>();
function hasAnchor(file: string, anchor: string): boolean {
  let anchors = anchorCache.get(file);
  if (!anchors) {
    const text = read(file);
    anchors = file.endsWith(".md") ? anchorsOf(text) : new Set([...text.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]!));
    anchorCache.set(file, anchors);
  }
  return anchors.has(anchor) || anchors.has(anchor.toLowerCase());
}

/** Each link target of a Markdown file with its line: inline links and images, reference definitions, HTML href and src. */
function linksIn(text: string): { target: string; line: number }[] {
  const body = prose(text);
  return [
    ...body.matchAll(/\]\(\s*<?([^()\s<>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g),
    ...body.matchAll(/^ {0,3}\[[^\]\n]+\]:\s*<?([^\s>]+)>?/gm),
    ...body.matchAll(/\s(?:href|src)="([^"]+)"/g),
  ].map((match) => ({ target: match[1]!, line: lineOf(body, match.index) }));
}

const isWebAddress = (target: string): boolean => /^[a-z][a-z0-9+.-]*:|^\/\//i.test(target);
const LINE_ANCHOR = /^L\d+(?:C\d+)?(?:-L\d+(?:C\d+)?)?$/;

/** Why a relative link from `file` leads nowhere (no such file, or no such heading), or null. A line anchor is check c's. */
function brokenLink(file: string, target: string): string | null {
  const hash = target.indexOf("#");
  const path = decodeURIComponent((hash < 0 ? target : target.slice(0, hash)).replace(/\?.*$/, ""));
  const anchor = hash < 0 ? "" : decodeURIComponent(target.slice(hash + 1));
  const to = path === "" ? file : posix.normalize(path.startsWith("/") ? path.slice(1) : posix.join(posix.dirname(file), path)).replace(/\/$/, "");
  if (to === ".." || to.startsWith("../")) return "leads out of the repository";
  if (!OWN_FILES.has(to) && !OWN_FOLDERS.has(to)) return "no such file";
  if (anchor === "" || LINE_ANCHOR.test(anchor) || !/\.(?:md|html)$/.test(to)) return null;
  return hasAnchor(to, anchor) ? null : "no such heading";
}

/** The relative links of a Markdown file that lead to no file, or to a heading the file lacks. */
function brokenLinks(file: string, text: string): string[] {
  return linksIn(text).flatMap(({ target, line }) => {
    const why = isWebAddress(target) ? null : brokenLink(file, target);
    return why === null ? [] : [`${file}:${line}: ${target} (${why})`];
  });
}

/** Source files whose comments and links cite the docs; tests and fixtures hold made-up paths as data. */
const CODE = OWN.filter((file) => /^(?:server|apps\/web\/src|packages\/(?:protocol|crypto|mux|ghostty-wasm|hc)|scripts|apps\/(?:mobile|desktop))\//.test(file)
  && /\.(?:ts|tsx|js|mjs|swift|java|kt|rs|sh|ps1|cs|css|html|xml)$/.test(file)
  && !/\.test\.|(?:^|\/)(?:fixtures|tests?|androidTest)\/|Tests\//.test(file));

const OWN_ADDRESS = /^https:\/\/github\.com\/(?:ovis-sh\/ovis|devswha\/(?:ovis|herdr-web-ui))\/blob\/[^/]+\//;

/**
 * The doc a citation names: one of this repository's GitHub addresses, a path from the repository's root, or a doc beside
 * the file (a bare `README.md` in apps/telemetry/ is apps/telemetry/README.md, else the root's).
 */
function citedDoc(file: string, path: string): string | null {
  if (path.startsWith("https:")) return OWN_FILES.has(path.replace(OWN_ADDRESS, "")) ? path.replace(OWN_ADDRESS, "") : null;
  const beside = posix.join(posix.dirname(file), path);
  const order = path.includes("/") ? [path, beside] : [beside, path];
  return order.find((doc) => OWN_FILES.has(doc)) ?? null;
}

const CITATION = /(?<![\w./-])((?:https:\/\/github\.com\/(?:ovis-sh\/ovis|devswha\/(?:ovis|herdr-web-ui))\/blob\/[^/\s]+\/)?(?:[\w.-]+\/)*[\w.-]+\.md)#([\w%-]+)/g;

/** The `<doc>.md#anchor` citations of a source file that lead to a heading the doc lacks, or to a doc that is gone. */
function brokenCitations(file: string, text: string): string[] {
  return [...text.matchAll(CITATION)].flatMap((match) => {
    const path = match[1]!;
    const anchor = decodeURIComponent(match[2]!);
    if (LINE_ANCHOR.test(anchor)) return [];
    const doc = citedDoc(file, path);
    const at = `${file}:${lineOf(text, match.index)}: ${match[0]}`;
    if (doc === null) return /^(?:https:|docs\/)/.test(path) ? [`${at} (no such file)`] : [];
    return hasAnchor(doc, anchor) ? [] : [`${at} (no such heading)`];
  });
}

describe("links in the docs", () => {
  // A link that leads nowhere lands on GitHub's 404 page, or at the top of a long page.
  it("lead to files that exist, and to headings they have", () => {
    fail(DOCS.flatMap((file) => brokenLinks(file, read(file))),
      "Point these links at a file that exists and a heading it has (GitHub's anchor: the heading in lower case, punctuation dropped, spaces as hyphens, a repeat ending in -1, -2 …), or give the target an <a id=\"…\"></a>:");
  });

  // The app, the installer and code comments send people to doc sections too, and a renamed heading breaks them silently.
  // Only `<doc>.md#anchor`: a section named in words (`docs/account.md, "In one press"`) is as often a bold paragraph
  // opener as a heading, which no anchor marks, so it cannot be told apart from a stale one.
  it("cited from code lead to sections the docs have", () => {
    fail(CODE.flatMap((file) => brokenCitations(file, read(file))),
      "These comments and links cite a doc section that is not there: name a heading the doc has (its anchor after #), or rename the heading back:");
  });

  it("knows a heading's anchor from its words", () => {
    expect(slug("Access and safety")).toBe("access-and-safety");
    expect(slug("3A. Install as a herdr plugin")).toBe("3a-install-as-a-herdr-plugin");
    expect(slug("Upstream findings and limits (2026-10-03)")).toBe("upstream-findings-and-limits-2026-10-03");
    expect(slug("The `ovis` command & its *flags*")).toBe("the-ovis-command--its-flags");
    expect(slug("Behind a [reverse proxy](x.md)")).toBe("behind-a-reverse-proxy");
    expect(slug("Behind a [`reverse-proxy`](x.md)")).toBe("behind-a-reverse-proxy");
    expect([...anchorsOf([
      "# A",
      "## Notes",
      "## Notes",
      "### Copilot's own API (`--ui-server`)",
      "## The `ovis-layout` document",
      "## `<agent>/draft-*` for gjc",
      "```",
      "# not a heading",
      "```",
      "The `ovis` command",
      "---",
      "<a id=\"own\"></a>",
      "",
    ].join("\n"))]).toEqual([
      "a",
      "notes",
      "notes-1",
      "copilots-own-api---ui-server",
      "the-ovis-layout-document",
      "agentdraft--for-gjc",
      "the-ovis-command",
      "own",
    ]);
  });

  it("knows a broken link from a good one, and a web address from a relative link", () => {
    const broken = (text: string) => brokenLinks("docs/guide.md", text).length;
    expect(broken("[quick start](#quick-start) [install](../INSTALL.md#binary-or-source) [layout](herdr-core-layout.md#the-ovis-layout-document) [docs](../docs/)")).toBe(0);
    expect(broken("[bad code-span anchor](herdr-core-layout.md#the---------------document)")).toBe(1);
    expect(broken("[nowhere](#no-such-heading-here)")).toBe(1);
    expect(broken("[gone](no-such-file.md)")).toBe(1);
    expect(broken("[ref]: ../no-such-file.md")).toBe(1);
    expect(broken("[site](https://ovis.sh/#nothing) <a href=\"mailto:a@b.c\">mail</a>")).toBe(0);
    expect(broken("`[in code](no-such-file.md)`\n```\n[fenced](no-such-file.md)\n```")).toBe(0);
  });

  it("knows a cited section the doc has from one it lacks", () => {
    expect(brokenCitations("apps/web/src/x.ts", "// see docs/guide.md#quick-start").length).toBe(0);
    expect(brokenCitations("apps/web/src/x.ts", "const help = \"https://github.com/ovis-sh/ovis/blob/main/docs/guide.md#no-such-section\";").length).toBe(1);
    expect(brokenCitations("apps/web/src/x.ts", "// docs/no-such-doc.md#x").length).toBe(1);
    expect(brokenCitations("apps/web/src/x.ts", "// https://github.com/someone/else/blob/main/README.md#their-own").length).toBe(0);
    expect(brokenCitations("apps/telemetry/x.ts", "// INSTALL.md#binary-or-source, and the README beside it: README.md#deploy").length).toBe(0);
    expect(brokenCitations("apps/telemetry/x.ts", "// README.md#no-such-part").length).toBe(1);
  });
});

// c. No doc links a line of this repository's code ---------------------------------------------------------------------

/** Links to lines of this repository's files: `…/blob/<ref>/server/x.ts#L10-L20`, or a relative `../apps/host/x.ts#L10`. */
function lineLinks(file: string, text: string): string[] {
  const body = file.endsWith(".md") ? prose(text) : text;
  const addresses = [...body.matchAll(/https:\/\/github\.com\/(?:ovis-sh\/ovis|devswha\/(?:ovis|herdr-web-ui))\/blob\/[^\s)"'#]+#L\d+[^\s)"']*/g)]
    .map((match) => `${file}:${lineOf(body, match.index)}: ${match[0]}`);
  const relative = file.endsWith(".md")
    ? linksIn(text).filter(({ target }) => !isWebAddress(target) && /#L\d+/.test(target) && !/\.md(?:[?#]|$)/.test(target)).map(({ target, line }) => `${file}:${line}: ${target}`)
    : [];
  return [...addresses, ...relative];
}

describe("links to lines of code", () => {
  // A line number moves with every edit above it, and the link then shows other code with no sign that it is wrong.
  it("are not in the docs", () => {
    fail([...DOCS, ...SITE_PAGES].flatMap((file) => lineLinks(file, read(file))),
      "Link the file and name the function or constant instead of its lines: a line number points at other code after the next edit above it.");
  });

  it("knows a line link from a link to a file or a section", () => {
    const found = (text: string) => lineLinks("docs/x.md", text).length;
    expect(found("[guard](../apps/host/routes/dispatch.ts#L223-L243)")).toBe(1);
    expect(found("see https://github.com/ovis-sh/ovis/blob/main/server/dispatch.ts#L223")).toBe(1);
    expect(found("[dispatch](../apps/host/routes/dispatch.ts) and [the guide](guide.md#quick-start)")).toBe(0);
    expect(found("[upstream](https://github.com/xtermjs/xterm.js/blob/master/src/x.ts#L10)")).toBe(0);
  });
});
