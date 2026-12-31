import { deepEqual, equal, ok } from "node:assert/strict";
import { gone, see, type Ways } from "./ways.ts";

export const FIRST_PICTURE_WAYS: Ways = {
  // WebKit draws nothing of a page that has so little in it before its script has run (LocalFrameView.cpp, visualCharacterThreshold), and did not draw what 0.5.19 had there either
  "a page whose script is long on its way shows that something comes, in the middle of any window and in the colours somebody chose, and one whose script is there at once shows nothing of it": { on: "chromium", async walk({ page, open }) {
    // which has all of it here from the second visit on
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    const held: (() => void)[] = [], ring = page.locator("#root > .boot > *");
    let holds = true;
    await page.route(/\/assets\/index-[^/]*\.js$/, async (route) => { if (holds) await new Promise<void>((goes) => { held.push(goes); }); await route.continue(); });
    const looks = (): Promise<{ off: number[]; size: number; opacity: number; picture: string; waits: unknown }> => ring.evaluate((one) => {
      const { x, y, width, height } = one.getBoundingClientRect(), { opacity, backgroundImage, maskImage } = getComputedStyle(one);
      return { off: [x + width / 2 - innerWidth / 2, y + height / 2 - innerHeight / 2].map(Math.abs), size: Math.min(width, height), opacity: Number(opacity), picture: backgroundImage === "none" ? maskImage : backgroundImage, waits: one.getAnimations()[0]?.effect?.getTiming().delay };
    });
    const pictures = new Set<string>();
    for (const [width, height, colorScheme, reducedMotion] of [[320, 568, "dark", "no-preference"], [390, 844, "light", "no-preference"], [844, 390, "dark", "reduce"], [1024, 1366, "light", "reduce"], [1440, 900, "dark", "no-preference"], [2560, 1440, "light", "no-preference"]] as const) {
      const at = `${width} × ${height}, ${colorScheme}, ${reducedMotion}`;
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme, reducedMotion });
      const opened = open("/");
      await ring.waitFor({ state: "attached" });
      // a quick one is here before that
      const { waits } = await looks();
      await ring.evaluate((one) => Promise.all(one.getAnimations().map(({ finished }) => finished)));
      const { off, size, opacity, picture } = await looks();
      ok(off.every((by) => by <= 1), `${at}: it is ${off.join(" and ")} px beside the middle`);
      deepEqual([at, waits, size, opacity], [at, 400, 28, 1]);
      ok(picture.startsWith("url("), `${at}: it is drawn as ${picture}`);
      if (reducedMotion === "no-preference") pictures.add(picture);
      for (const goes of held.splice(0)) goes();
      await opened;
      await gone(ring);
      await see(page.getByRole("link", { name: /^landing/ }));
    }
    equal(pictures.size, 2, "one for a dark page and one for a light one");
    // with nothing in its way the page has drawn itself before anybody could see it
    holds = false;
    await page.addInitScript(() => {
      const look = (): void => { const one = document.querySelector("#root > .boot > *"); if (one && Number(getComputedStyle(one).opacity) > 0) Object.assign(globalThis, { flashed: true }); requestAnimationFrame(look); };
      requestAnimationFrame(look);
    });
    await open("/");
    await see(page.getByRole("link", { name: /^landing/ }));
    equal(await page.evaluate("globalThis.flashed === true"), false);
  } },
};
