import { expect, it } from "bun:test";
import { join } from "node:path";
import { runInThisContext } from "node:vm";
import { parseSync } from "vite";
import { goesOnWith } from "../../../packages/wire/preferences.ts";

/**
 * Every word that is written in Korean beside its English is written in Japanese and in Chinese too, and says as much. The
 * words are found in the sources, so a part that comes later is read here without being named: files of one language each
 * (`words/ko.ts`), `{ en, ko }`, `const ko`, `language === "ko" ? … : …`, and the rows of a table (`reasons.ts`).
 */
const NEXT = join(import.meta.dirname, ".."), SERVER = join(NEXT, "../../packages/api"), LANGUAGES = ["en", "ko", "ja", "zh"] as const, NEW = ["ja", "zh"] as const;
type Language = typeof LANGUAGES[number];
interface Node { type: string; start: number; end: number; [key: string]: unknown }
interface Source { text: string; tops: Map<string, Node>; imported: Map<string, [file: string, name: string]>; body: Node[]; evaluated: Map<string, unknown> }
/** Where the words of one part in one language stand: some file, and a piece of its text. */
type Place = [Source, Node];
interface Part { name: string; at: Partial<Record<Language, Place>>; row?: true }

/** Names, keys of a keyboard and commands, which are written alike on purpose: by the end of the key. */
const NAMES = [
  "providers.github", "providers.google", "providers.apple", "routes.tailscale", "ways.ssh", "groups.github", "about.version", "themes.codex", "themes.catppuccin", "themes.catppuccin-latte", "themes.tokyo-night", "themes.tokyo-night-day",
  "enterKey", "keys.BackTab", "keys.ctrl-c", "keys.ctrl-d", "keys.ctrl-z", "terminal.mb(7001)", "terminal.mb(1)", "kind.pr",
  // a command, and a switch of Brave's own settings
  "github.cliDesc", ":brave",
];
const STAYS: Readonly<Record<typeof NEW[number], readonly string[]>> = {
  ja: [...NAMES, "browser-words.ts:ok", "names.BackTab", "new.tsx:pc", "agents.pcPicker", "git-address.tsx:git", "kind.issue"],
  zh: [...NAMES, "names.Escape", "names.BackTab", "new.tsx:agent", "new.tsx:onlyTerminal", "models.agent", "move-en.ts:Shell"],
};
/** Terms that were given up for another: one thing has one name. A Mac has its own for one of its switches. */
const GIVEN_UP = { ja: /端末|デフォルト|(?<!リモート)ログイン(?!環境|が終わる)|ブラウザ(?!ー)|キャンセルされ/, zh: /(?<!反向)代理|智能体|特工|您|帐户|签出|(?<!方向键)面板/ };

const isNode = (one: unknown): one is Node => typeof one === "object" && one !== null && "type" in one;
const inside = (node: Node): Node[] => Object.values(node).flat().filter(isNode);
const literal = (node: unknown): unknown => isNode(node) ? node["name"] ?? node["value"] : undefined;

const sources = new Map<string, Source>();
async function sourceOf(file: string): Promise<Source> {
  const text = await Bun.file(file).text(), body = (parseSync(file, text).program as unknown as { body: Node[] }).body;
  const source: Source = { text, body, tops: new Map(), imported: new Map(), evaluated: new Map() };
  for (const one of body) {
    if (one.type === "ImportDeclaration") for (const named of one["specifiers"] as Node[]) source.imported.set(literal(named["local"]) as string, [join(file, "..", literal(one["source"]) as string), literal(named["imported"]) as string]);
    const said = one.type === "ExportNamedDeclaration" ? one["declaration"] : one;
    if (isNode(said) && said.type === "VariableDeclaration") for (const made of said["declarations"] as Node[]) if (isNode(made["init"])) source.tops.set(literal(made["id"]) as string, made["init"]);
  }
  return source;
}
for (const folder of [join(NEXT, "client"), SERVER]) for await (const name of new Bun.Glob("**/*.{ts,tsx,js}").scan(folder)) if (!/\.test\.|\.d\.ts$|^public\//.test(name)) sources.set(join(folder, name), await sourceOf(join(folder, name)));

/** A name that stands for words, here or in the file it comes from. */
function placeOf(source: Source, node: Node): Place | undefined {
  if (node.type !== "Identifier") return [source, node];
  const name = literal(node) as string, here = source.tops.get(name), [file, there] = source.imported.get(name) ?? [];
  const from = here ? source : sources.get(file!), found = here ?? from?.tops.get(there!);
  return found && from && [from, found];
}

const transpiler = new Bun.Transpiler({ loader: "ts" });
const SAME = Symbol("what another file or the page gives");
/** What is behind a piece of the text. A name of the same file is read when it is wanted; what comes from elsewhere says what it was given. */
function valueOf([source, node]: Place): unknown {
  const said = (...given: unknown[]): string => given.filter((one) => typeof one !== "function").join(" ");
  const scope = new Proxy({}, {
    has: (_, name) => typeof name === "string" && !(name in globalThis) && name !== "said",
    get(_, name) {
      if (typeof name !== "string") return undefined;
      const top = source.tops.get(name);
      if (!top || name === "language") return Object.assign(said, { [SAME]: true });
      if (!source.evaluated.has(name)) source.evaluated.set(name, valueOf([source, top]));
      return source.evaluated.get(name);
    },
  });
  const code = transpiler.transformSync(`globalThis.said = (${source.text.slice(node.start, node.end)});`).replace(/^globalThis\.said = /, "return ");
  return (runInThisContext(`(function (scope) { with (scope) { ${code} } })`) as (scope: object) => unknown)(scope);
}

const parts: Part[] = [];
for (const [file, source] of sources) {
  const name = file.slice(NEXT.length + 1);
  // files of one language each
  if (/\/(?:[\w-]+-)?en\.ts$/.test(name)) {
    const at: Part["at"] = {};
    for (const language of LANGUAGES) {
      const other = sources.get(file.replace(/en\.ts$/, `${language}.ts`)), words = other && [...other.tops].find(([made]) => /words$/i.test(made))?.[1];
      if (words) at[language] = [other, words];
    }
    parts.push({ name, at });
  }
  // constants of a file: `en` and `ko`, or `EN` and `KO`
  const top = (language: string): Place | undefined => { const made = [language, language.toUpperCase()].find((one) => source.tops.has(one) || source.imported.has(one)); return made === undefined ? undefined : placeOf(source, { type: "Identifier", start: 0, end: 0, name: made }); };
  if (source.tops.has("ko") || source.tops.has("KO")) parts.push({ name, at: Object.fromEntries(LANGUAGES.flatMap((language) => { const place = top(language); return place ? [[language, place]] : []; })) });
  const walk = (node: Node): void => {
    if (node.type === "ObjectExpression") {
      const at = Object.fromEntries((node["properties"] as Node[]).flatMap((one): [string, Place][] => { const key = String(literal(one["key"])); return one.type === "Property" && !one["shorthand"] && (LANGUAGES as readonly string[]).includes(key) && isNode(one["value"]) && !source.text.slice(one["value"].start, one["value"].end).includes("import(") ? [[key, [source, one["value"]]]] : []; })) as Part["at"];
      if (at.ko && typeof valueOf(at.ko) !== "number") parts.push({ name: `${name}:${source.text.slice(0, node.start).split("\n").length}`, at });
    }
    // a row of a table: what a PC says in English, and that in Korean, Japanese and Chinese
    if (node.type === "ArrayExpression") {
      const [english, ...columns] = node["elements"] as Node[];
      if (english && "regex" in english && /[가-힣]/.test(String(literal(columns[0])))) parts.push({ name: `${name}:${source.text.slice(0, node.start).split("\n").length}`, row: true, at: Object.fromEntries((["ko", ...NEW] as const).flatMap((language, column) => columns[column] ? [[language, [source, columns[column]]]] : [])) });
    }
    // `language === "ko" ? … : language === "ja" ? … : …`, of the page's own language
    if (node.type === "ConditionalExpression" && source.imported.has("language")) {
      const at: Partial<Record<string, Node>> = {};
      let now: Node = node;
      for (; now.type === "ConditionalExpression"; now = now["alternate"] as Node) {
        const test = now["test"] as Node;
        if (test.type !== "BinaryExpression" || literal(test["left"]) !== "language") break;
        at[literal(test["right"]) as string] = now["consequent"] as Node;
      }
      if (at["ko"] && !source.text.slice(node.start, node.end).includes("import(")) {
        const chosen = Object.fromEntries([...Object.entries(at), ["en", now] as const].flatMap(([language, one]) => { const place = placeOf(source, one!); return place ? [[language, place]] : []; })) as Part["at"];
        // most of them choose between the constants above
        if (!parts.some((part) => part.name === name && LANGUAGES.every((language) => part.at[language]?.[1] === chosen[language]?.[1]))) parts.push({ name: `${name}:${source.text.slice(0, node.start).split("\n").length}`, at: chosen });
        return;
      }
    }
    inside(node).forEach(walk);
  };
  source.body.forEach(walk);
}

/** An argument one finds again in what is said, as the English says what it takes. */
function mark(source: Source, parameter: Node, at: number): unknown[] {
  const type = ((parameter["left"] as Node | undefined ?? parameter)["typeAnnotation"] as Node | undefined)?.["typeAnnotation"] as Node | undefined, text = type ? source.text.slice(type.start, type.end) : "";
  const many = [`«a${at}»`, `«b${at}»`], number = 7001 + at;
  const values = /^\(?(?:readonly )?string\[\]|^\(?readonly string/.test(text) ? [many] : /=>/.test(text) ? [String] : text === "number" ? [number, 1] : text === "boolean" ? [true, false] : /^"/.test(text) ? [...text.matchAll(/"([^"]*)"/g)].map(([, one]) => one) : /\bnumber\b/.test(text) && !/string/.test(text) ? [number] : [`«a${at}»`];
  return parameter["optional"] || /\bnull\b/.test(text) ? [...values, /\bnull\b/.test(text) ? null : undefined] : values;
}
const MARK = /«[^»]*»|700\d/g;

/** What every word says, by its key; and of a function, by what it was given. */
function said([source, node]: Place, english: Map<string, unknown[][]> | null, calls: Map<string, unknown[][]>): Map<string, string> {
  const all = new Map<string, string>();
  const at = (value: unknown, key: string, from: Node | undefined): void => {
    if (typeof value === "string") all.set(key, value);
    else if (typeof value === "function") {
      if (from) {
        const marks = (from["params"] as Node[]).map((parameter, index) => mark(source, parameter, index));
        const longest = Math.max(1, ...marks.map(({ length }) => length));
        calls.set(key, Array.from({ length: longest }, (_, turn) => marks.map((some) => some[turn % some.length])));
      }
      for (const given of (english ?? calls).get(key) ?? [[]]) at((value as (...given: unknown[]) => unknown)(...given), `${key}(${given.map(String).join(", ")})`, undefined);
    } else if (typeof value === "object" && value !== null) {
      let object = from;
      while (object && object.type !== "ObjectExpression" && isNode(object["expression"])) object = object["expression"];
      const written = new Map((object?.type === "ObjectExpression" ? object["properties"] as Node[] : []).map((one) => [String(literal(one["key"])), one["value"] as Node]));
      for (const [name, one] of Object.entries(value)) at(one, key ? `${key}.${name}` : name, written.get(name));
    }
  };
  at(valueOf([source, node]), "", english ? undefined : node);
  return all;
}

/** What a row takes from the sentence that it stands for. */
const taken = (words: string): string => [...new Set(words.match(/\$\d|…/g))].sort().join(" ");

/** Every word with what is wrong of it. */
function wrong({ name, at, row }: Part): string[] {
  if (!at.ko) return [`${name}: nothing in ko`];
  const calls = new Map<string, unknown[][]>(), english = said(at.en ?? at.ko, null, calls), korean = said(at.ko, calls, calls);
  return NEW.flatMap((language) => {
    if (!at[language]) return [`${name}: nothing in ${language}`];
    const words = said(at[language], calls, calls);
    return [...english].flatMap(([key, en]) => {
      const now = words.get(key), ko = korean.get(key) ?? "", its = `${name} ${language} ${key}`;
      if (now === undefined) return [`${its}: is not there`];
      if (STAYS[language].some((one) => `${name.replace(/:\d+$/, "")}:${key}`.endsWith(one))) return [];
      const plain = now.replace(MARK, "");
      return [
        ...[...new Set(en.match(MARK) ?? [])].filter((one) => ko.includes(one) && !now.includes(one)).map((one) => `${its}: lost ${one}: ${now}`),
        ...row && taken(now) !== taken(ko) ? [`${its}: takes ${taken(now)} for ${taken(ko)}: ${now}`] : [],
        ...now === en && /[a-z]/i.test(plain) || /(?:\b[A-Za-z][a-z]+ ){3}/.test(plain) ? [`${its}: is English: ${now}`] : [],
        ...GIVEN_UP[language].test(now) || /[가-힣]/.test(now) || language === "zh" && /[ぁ-んァ-ヴ]/.test(now) ? [`${its}: a word of elsewhere: ${now}`] : [],
        ...language === "ja" && /[ぁ-んァ-ヶ一-龠]\.(?: |$)/.test(now) || language === "zh" && /[一-龠](?:[.,!?;]|:)(?: |$)/.test(now) ? [`${its}: a mark of English: ${now}`] : [],
      ];
    });
  });
}

it("finds the words of every part", () => {
  expect(parts.length).toBeGreaterThan(40);
  for (const name of ["client/words/en.ts", "client/words/settings/en.ts", "client/words/settings/agents-en.ts", "client/chat/words.ts", "client/box/words.ts", "client/away.tsx", "client/pull-window.tsx", "client/git-address.tsx"]) expect(parts.map((one) => one.name)).toContain(name);
  expect(parts.filter(({ name, row }) => row && name.startsWith("client/reasons.ts:")).length).toBe([...sources.get(join(NEXT, "client/reasons.ts"))!.text.matchAll(/^ {2}\[\//gm)].length);
});

it("says in Japanese and Chinese all that the English says, with what it is given, and none of it in English", () => {
  expect(parts.flatMap(wrong)).toEqual([]);
});

it("tells an agent to go on after a limit in the words of the button in its chat, in the language that was chosen", async () => {
  for (const language of LANGUAGES) {
    const { words } = await import(`./words/${language}.ts`) as { words: { quickReplies: readonly string[] } };
    expect([language, goesOnWith({ goOnAfterLimit: true, language })]).toEqual([language, words.quickReplies[0]!]);
  }
  expect([goesOnWith({ goOnAfterLimit: true }), goesOnWith({ goOnAfterLimit: true, language: "tlh" }), goesOnWith({ language: "ko" }), goesOnWith({ goOnAfterLimit: "yes" })]).toEqual(["continue", "continue", null, null]);
});
