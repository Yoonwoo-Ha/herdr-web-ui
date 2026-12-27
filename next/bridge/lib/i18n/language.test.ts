import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { openPage, type Page } from "../../../../apps/web/src/lib/page.fixture.ts";
import { DICTIONARY_META, preloadDictionary } from "./language.ts";

describe("preloadDictionary", () => {
  let page: Page;
  const urls = { ko: "/assets/i18n.ko-a.js", ja: "/assets/i18n.ja-b.js", zh: "/assets/i18n.zh-c.js" };

  beforeEach(() => {
    page = openPage();
    const meta = page.window.document.createElement("meta");
    meta.setAttribute("name", DICTIONARY_META);
    meta.setAttribute("content", JSON.stringify(urls));
    page.window.document.head.appendChild(meta);
  });
  afterEach(async () => { await page.close(); });

  const preloads = (): string[] => [...page.window.document.querySelectorAll('link[rel="modulepreload"]')].map((link) => link.getAttribute("href") ?? "");

  it("fetches the saved language's dictionary as a module preload", () => {
    expect(preloadDictionary(page.window.document as unknown as Document, "ko", ["ja-JP"])).toBe(urls.ko);
    expect(preloads()).toEqual([urls.ko]);
  });

  it("follows the browser's language when the setting is System or unreadable", () => {
    expect(preloadDictionary(page.window.document as unknown as Document, "system", ["fr-FR", "ja-JP"])).toBe(urls.ja);
    expect(preloadDictionary(page.window.document as unknown as Document, 42, ["zh-CN"])).toBe(urls.zh);
    expect(preloads()).toEqual([urls.ja, urls.zh]);
  });

  it("fetches nothing for English or a page the build named no dictionaries in", () => {
    expect(preloadDictionary(page.window.document as unknown as Document, "en", ["ko-KR"])).toBeNull();
    page.window.document.querySelector(`meta[name="${DICTIONARY_META}"]`)?.remove();
    expect(preloadDictionary(page.window.document as unknown as Document, "ko", [])).toBeNull();
    expect(preloads()).toEqual([]);
  });
});
