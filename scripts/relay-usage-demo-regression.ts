/**
 * Settings → PCs & devices → More settings → Relay data in a real browser: the group draws a PC's sums once that PC
 * passed something through the relay, and takes no place while none did. Only a browser can say the second: the group
 * hides itself with `:has()`, which the DOM the unit tests run in does not match. Its table also stays inside its card
 * at a phone's width.
 *
 * The real client over the demo's fixture transport, whose PC counted relay traffic only with its relay on
 * (`?demo_relay=on`), in a disposable loopback copy; no herdr session is opened. A PC's window (1440) and a phone (390).
 */
import assert from "node:assert/strict";
import { withDemoBrowser } from "./demo-browser.ts";
import { openSettingsFolds, sheetRisen } from "./settings-page.ts";

const CASES = [
  { name: "a PC's window", width: 1440, height: 900, phone: false },
  { name: "a phone", width: 390, height: 844, phone: true },
] as const;

await withDemoBrowser({ tempPrefix: "ovis-relay-usage-demo-" }, async ({ newContext, baseUrl }) => {
  for (const { name, width, height, phone } of CASES) {
    for (const used of [true, false]) {
      const context = await newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
      try {
        await context.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" })));
        const page = await context.newPage();
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.goto(`${baseUrl}?settings=devices${used ? "&demo_relay=on" : ""}`);
        await page.locator(".settings-dialog").waitFor();
        await sheetRisen(page);
        await openSettingsFolds(page);
        const group = page.locator('.settings-dialog [data-section="relay-usage"]');
        await group.waitFor({ state: "attached" });
        const drawn = (): Promise<string> => group.evaluate((node) => getComputedStyle(node).display);
        if (used) {
          const pc = group.locator(".relay-usage-pc");
          await pc.waitFor();
          assert.notEqual(await drawn(), "none", `${name}: the group is drawn once a PC has sums`);
          assert.deepEqual(await pc.locator("tbody td").allTextContents(), ["18 MB", "640 KB", "212 MB", "5 MB", "1.3 GB", "38 MB"], `${name}: the run, today and the last seven days, each sent and received`);
          const cut = await pc.evaluate((node) => {
            const card = node.closest(".settings-card")!.getBoundingClientRect();
            return [...node.querySelectorAll("caption, th, td")].filter((cell) => {
              const box = cell.getBoundingClientRect();
              return box.left < card.left - 0.5 || box.right > card.right + 0.5;
            }).map((cell) => cell.textContent);
          });
          assert.deepEqual(cut, [], `${name}: the table stays inside its card`);
        } else {
          assert.equal(await group.locator(".relay-usage-pc").count(), 0, `${name}: a PC that passed nothing through the relay draws no table`);
          assert.equal(await drawn(), "none", `${name}: the group takes no place while no PC has sums`);
        }
        assert.deepEqual(errors, []);
        console.log(`PASS ${width}px ${name}, ${used ? "relay used: the PC's sums are drawn inside their card" : "relay never used: nothing is drawn"}`);
      } finally {
        await context.close();
      }
    }
  }
});
