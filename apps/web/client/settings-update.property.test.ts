import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { join } from "node:path";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { translated } from "./reasons.ts";
import { words as ja } from "./words/settings/ja.ts";
import { words as ko } from "./words/settings/ko.ts";
import { words as zh } from "./words/settings/zh.ts";

/** What a file of the PC says in quotes, without what it only says of itself. */
const textOf = async (file: string): Promise<string> => (await Bun.file(join(import.meta.dirname, "../../..", file)).text()).replace(/^\s*(?:\/\*[\s\S]*?\*\/|\/\/.*$)/gm, "");
const quoted = (text: string, said: RegExp): string[] => [...text.matchAll(said)].map((found) => found.slice(1).find((one) => one !== undefined)!.replaceAll("\\`", "`"));
const SENTENCE = /"([A-Z][^"\n]+\.)"|`([A-Z](?:[^`\\]|\\.)+(?:\.|\$\{WHERE_TO_LOOK\}))`/g;

const HOST = "apps/host", UPDATES = `${HOST}/services/updates`, PROTOCOL = "packages/protocol";
const [failures, bun, core, updates, updater, releases, answers, supervisor, launcher] = await Promise.all([`${HOST}/platform/shown-failure.ts`, `${PROTOCOL}/bun-requirement.ts`, `${PROTOCOL}/hc-version.ts`, `${PROTOCOL}/update.ts`,
  `${UPDATES}/updater.ts`, `${UPDATES}/binary-updates.ts`, `${UPDATES}/update-api.ts`, `${HOST}/supervisor.ts`, "crates/ovis-launcher/src/main.rs"].map(textOf)) as [string, string, string, string, string, string, string, string, string];
const LOOK = /WHERE_TO_LOOK = "([^"]+)"/.exec(failures)![1]!, RESTORED = "Previous version restored.";
/** That the Bun of the PC is too old, for each way in which one is replaced. */
const [, needs, then] = /`(Ovis [^`]+)`[\s\S]*`\$\{bunNeed\(refusal\)\}((?:[^`\\]|\\.)+)`/.exec(bun)!;
const BUN = quoted(/type BunUpdate = (.+);/.exec(bun)![1]!, /"([^"]+)"/g).map((way) => needs! + then!.replaceAll("\\`", "`").replace("${refusal.update}", way).replace(/\$\{refusal\.update === "([^"]+)" \? "([^"]+)" : ""\}/, (_, one: string, more: string) => way === one ? more : ""));
/** An updater from before it chose its words puts the command that it ran before these. */
const NEEDS = [...BUN, ...quoted(core, SENTENCE)];
/** Why an update was not put on, in the words of the PC, with a hole for what it names: all that its updater, its supervisor and its launcher say of it. */
const FAILED = [...NEEDS, ...quoted(bun, /export const \w+ = "([^"]+)"/g), ...[failures, updates, updater, releases].flatMap((text) => quoted(text, SENTENCE)).filter((one) => one !== LOOK), ...quoted(supervisor, /notice: [^"]+"\w+"\]\s*\? "([^"]+)"/g), ...quoted(launcher, /"((?:The (?:new bridge|update|install) |Another install |current\.json could )[^"\n]+\.)"/g)]
  .map((one) => one.replace("${WHERE_TO_LOOK}", LOOK));
/** What the launcher may have to add. */
const MORE = quoted(launcher, /notice\.push_str\((?:&format!\()?"([^"]+)"/g);
/** Why the PC does not do what somebody pressed, by its code. What names a field of the request is told to a program. */
const REFUSED = [...answers.matchAll(/fail\("(\w+)", (?:[\w.]+ \?\? )?"([^"]+)"/g)].map(([, code, message]) => ({ code: code!, message: message! })).filter(({ message }) => !/\/api\/|_revision|_id/.test(message));

const WORDS = { ko, ja, zh }, LANGUAGES = ["ko", "ja", "zh"] as const;
const WRITTEN = { ko: /[가-힣]/, ja: /[ぁ-ん]/, zh: /^(?=.*[一-龠])[^ぁ-んァ-ヴ가-힣]*$/ };

const page = new Window({ url: "http://127.0.0.1/" });
const stands: Record<string, unknown> = { window: page, document: page.document, navigator: page.navigator, localStorage: page.localStorage, location: page.location, history: page.history, matchMedia: page.matchMedia.bind(page), getComputedStyle: page.getComputedStyle.bind(page), Node: page.Node, Element: page.Element, HTMLElement: page.HTMLElement, SVGElement: page.SVGElement, CSS: page.CSS, IS_REACT_ACT_ENVIRONMENT: true };
let had: (readonly [string, PropertyDescriptor | undefined])[] = [], root: Root, row: () => ReturnType<typeof createElement>, rows = 0;
/** What the PC says of its releases, and to whoever asks it to look for one. */
let told: object, refusal: object;
beforeAll(async () => {
  had = [...Object.keys(stands), "fetch"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(stands)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  page.localStorage.setItem("ovis:settings", JSON.stringify({ language: "ko" }));
  globalThis.fetch = (async (url: string, how?: RequestInit) => how?.method === "POST" ? Response.json({ error: refusal }, { status: 409 }) : Response.json(url.endsWith("/api/updates") ? told : {})) as unknown as typeof fetch;
  await (await import("./words.ts")).learn();
  const { createRoot } = await import("react-dom/client"), { Words } = await import("./settings-parts.tsx"), { VersionRow } = await import("./settings-update.tsx");
  const box = page.document.createElement("div");
  page.document.body.append(box);
  root = createRoot(box as unknown as HTMLElement);
  row = () => createElement(Words.Provider, { value: ko }, createElement(VersionRow, { key: rows += 1, own: { address: "" } as Parameters<typeof VersionRow>[0]["own"], watchOnly: false }));
});
afterAll(async () => {
  await act(async () => root.unmount());
  for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
  await page.happyDOM.close();
});

/** What the row of the settings says is wrong, to who reads Korean. */
async function shown(): Promise<string> {
  const found = (): string | undefined => page.document.querySelector("[role=alert]")?.textContent ?? undefined, turn = (): Promise<void> => act(() => new Promise<void>((next) => { setImmediate(next); }));
  // another one says what the row is for
  const checks = () => [...page.document.querySelectorAll("button")].find((one) => one.textContent === ko.about.check);
  await act(async () => root.render(row()));
  for (let left = 50; left > 0 && !checks(); left--) await turn();
  if (!found()) await act(async () => checks()!.click());
  for (let left = 50; left > 0 && !found(); left--) await turn();
  return found() ?? "nothing";
}

const version = fc.tuple(fc.nat(20), fc.nat(20), fc.nat(200), fc.option(fc.nat(30))).map(([major, minor, patch, beta]) => `${major}.${minor}.${patch}${beta === null ? "" : `-beta.${beta}`}`);
const named = (sentence: string, names: string[]): string => { let next = 0; return sentence.replace(/\$?\{[^}]*\}/g, () => names[next++]!); };
const failed = fc.record({ of: fc.constantFrom(...FAILED), ran: fc.boolean(), restored: fc.boolean(), more: fc.subarray(MORE) }), refused = fc.constantFrom(...REFUSED);

test("why a PC did not put an update on is said in the language of who reads, with what it names, whatever the reason and however it is told (#7396, #7402)", async () => {
  expect([FAILED.length > 30, REFUSED.length > 5, MORE.length > 1]).toEqual([true, true, true]);
  await fc.assert(fc.asyncProperty(fc.oneof({ weight: 4, arbitrary: failed }, refused), fc.array(version, { minLength: 4, maxLength: 4 }), async (why, names) => {
    const code = "code" in why ? why.code : /different release/.test(why.of) ? "update_offer_changed" : null, needed = "of" in why && NEEDS.includes(why.of);
    const message = "code" in why ? why.message : (needed && why.ran ? "/home/me/.bun/bin/bun --bun run failed: $ bun scripts/typecheck.ts\n" : "") + [named(why.of, names), ...why.restored && !why.of.endsWith(RESTORED) ? [RESTORED] : []].join(" ") + why.more.map((one) => named(one, ["ENOSPC"])).join("");
    const idle = { managed: true, phase: "idle", current_version: "0.6.0", latest_revision: null, latest_version: null, available: false, checked_at: null, blocked_reason: null, error: null };
    [told, refusal] = "code" in why ? [idle, { code, message }] : [{ ...idle, phase: "error", error: message, error_code: code }, {}];
    const said = { ko: await shown(), ja: "", zh: "" };
    for (const language of ["ja", "zh"] as const) said[language] = code === "update_offer_changed" ? WORDS[language].about.changed : translated(WORDS[language].about.blocked(message), language);
    for (const language of LANGUAGES) {
      expect(said[language]).toMatch(WRITTEN[language]);
      // no sentence of the PC is left as it was
      expect(message.split(/(?<=\.)\s+/).filter((one) => said[language].includes(one))).toEqual([]);
      if (code !== "update_offer_changed" && "of" in why) expect(names.slice(0, (why.of.match(/\$?\{[^}]*\}/g) ?? []).length).filter((one) => !said[language].includes(one))).toEqual([]);
    }
    // the two that came back, and every other one once
  }), { examples: [
    [{ of: BUN[0]!, ran: false, restored: false, more: [] }, ["0.7.0", "1.5", "1.4.2", ""]], [{ of: NEEDS[BUN.length]!, ran: false, restored: true, more: [] }, ["0.1.24", "", "", ""]],
    ...[...FAILED.map((of) => ({ of, ran: false, restored: false, more: [] })), ...REFUSED].map((why): [typeof why, string[]] => [why, ["0.7.1", "1.6.2", "1.5.3", ""]]),
  ] });
});
