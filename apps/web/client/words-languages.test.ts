import { expect, it } from "bun:test";
import { join } from "node:path";
import { goesOnWith } from "../../../packages/wire/preferences.ts";
import { LANGUAGES, MARK, NEXT, type Part, parts, said, sources } from "./words.fixture.ts";

/** Every word that is written in Korean beside its English is written in Japanese and in Chinese too, and says as much. */
const NEW = ["ja", "zh"] as const;
/** Names, keys of a keyboard and commands, which are written alike on purpose: by the end of the key. */
const NAMES = [
  "providers.github", "providers.google", "providers.apple", "routes.tailscale", "ways.ssh", "groups.github", "about.version", "themes.codex", "themes.catppuccin", "themes.catppuccin-latte", "themes.tokyo-night", "themes.tokyo-night-day",
  "themes.black", "themes.gruvbox", "themes.gruvbox-light", "themes.one-dark", "themes.one-light", "themes.solarized", "themes.solarized-light", "themes.kanagawa", "themes.kanagawa-lotus", "themes.rose-pine", "themes.rose-pine-dawn", "themes.dracula", "themes.nord", "themes.vesper",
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
