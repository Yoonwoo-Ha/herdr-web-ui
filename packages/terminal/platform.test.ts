import { expect, test } from "bun:test";
import { stubGlobals } from "../../apps/web/bridge/lib/test-helpers.ts";
import { isWebKit } from "./platform.ts";

test("WebKit is told from Chrome, which names it too", () => {
  const says = (userAgent: string): boolean => {
    const restore = stubGlobals({ navigator: { userAgent } });
    try { return isWebKit(); } finally { restore(); }
  };
  const kit = "AppleWebKit/605.1.15 (KHTML, like Gecko)", blink = "AppleWebKit/537.36 (KHTML, like Gecko)";
  for (const agent of [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${kit} Mobile/15E148`, `Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${kit} CriOS/143.0 Mobile/15E148 Safari/604.1`, `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${kit} Version/27.2 Safari/605.1.15`]) expect(says(agent)).toBe(true);
  for (const agent of [`Mozilla/5.0 (Linux; Android 16; wv) ${blink} Version/4.0 Chrome/133.0 Mobile Safari/537.36`, `Mozilla/5.0 (X11; Linux x86_64) ${blink} HeadlessChrome/159.0 Safari/537.36`, "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0"]) expect(says(agent)).toBe(false);
});
