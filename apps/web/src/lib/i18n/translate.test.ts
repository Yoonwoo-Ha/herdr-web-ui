import { afterEach, expect, it } from "bun:test";
import { host } from "../../../../../next/bridge/lib/host.ts";
import { deviceLabel } from "../../../../../next/bridge/lib/phone.ts";
import { withProperties } from "../test-helpers.ts";
// as today's page has them (main.tsx, settings.ts)
import { languageLoaded, setCurrentLanguage, t as todays } from "../i18n.ts";
import { t } from "../../../../../next/bridge/lib/i18n/translate.ts";

afterEach(() => { setCurrentLanguage("en"); });

it.each([
  ["ko", "Ovis 앱 (iPhone)", "이 기기는 보기만 할 수 있습니다."], ["ja", "Ovis アプリ (iPhone)", "この端末は閲覧のみできます。"], ["zh", "Ovis 应用 (iPhone)", "此设备只能查看。"], ["en", "Ovis app (iPhone)", "This device can only watch."],
] as const)("says a device's name and what a PC refused in %s, with the words that today's page has loaded", async (language, name, refused) => {
  expect(languageLoaded(language) || language === "en").toBe(true);
  setCurrentLanguage(language);
  expect(deviceLabel("iPhone", 5, true)).toBe(name);
  expect([t, todays].map((says) => says("This device can only watch."))).toEqual([refused, refused]);
  const answer = Object.assign(async () => Response.json({ error: { code: "read_only" } }, { status: 403 }), { preconnect: () => {} });
  await withProperties(globalThis, { fetch: answer }, async () => { await expect(host.access.fetchPushKey()).rejects.toThrow(refused); });
});
