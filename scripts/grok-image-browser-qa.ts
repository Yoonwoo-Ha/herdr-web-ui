import assert from "node:assert/strict";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { transcriptPage } from "../server/conversation.ts";
import { grokImage } from "../server/grok.ts";
import type { ConversationResponse } from "../shared/protocol.ts";
import { withBunFixtureBrowser } from "./fixture-browser-harness.ts";

const RED = "grok-image:db47bba5fe6470a832370fa0ca3cbfd9194dd1e36eaa3d67fdd33bea01d4b66a";
const BLUE = "grok-image:c75fe07b33afb7b182fa53cd500727a7cfa1699443a17d87d053d6536ad65438";
const served: string[] = [];

async function decoded(page: Page, selector: string): Promise<number[][]> {
  await page.waitForFunction((selector) => {
    const imgs = [...document.querySelectorAll<HTMLImageElement>(selector)];
    return imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0);
  }, selector);
  return page.locator(selector).evaluateAll((imgs) => imgs.map((img) => [(img as HTMLImageElement).naturalWidth, (img as HTMLImageElement).naturalHeight]));
}

let eventsPath = "";
let conversation!: ConversationResponse;

// withBunFixtureBrowser resolves root with realpathSync: grokImage serves only a session file by its real path
await withBunFixtureBrowser({
  tempPrefix: "herdr-grok-image-browser-",
  entry: "scripts/chat-history-fixture.tsx",
  beforeServe(root) {
    eventsPath = join(root, "sessions", "%2Ftmp%2Fgrok-proj", "01a19135-9ed8-7802-9f7f-c2c74a10a956", "updates.jsonl");
    mkdirSync(join(eventsPath, ".."), { recursive: true });
    copyFileSync(new URL("../server/fixtures/grok/pictures-1.0.67.jsonl", import.meta.url), eventsPath);
    const { source, turns, metadata } = transcriptPage("grok-transcript", eventsPath);
    conversation = { source, history_id: "fixture", cursor: null, turns, metadata };
  },
  async fetch(_request, url) {
    if (url.pathname === "/api/pane/conversation/image") {
      const ref = url.searchParams.get("ref") ?? "";
      served.push(ref);
      const image = await grokImage(eventsPath, ref);
      return image ? new Response(image.bytes, { headers: { "content-type": image.mediaType } }) : new Response(JSON.stringify({ error: { code: "image_not_found" } }), { status: 404 });
    }
    if (url.pathname.endsWith("/pane/commands")) return Response.json({ commands: [] });
    return null;
  },
}, async ({ evidence, openPage, shot }) => {
  for (const [label, pageOptions] of [
    ["desktop", { width: 1200, height: 800 }],
    ["phone", { phone: true }],
  ] as const) {
    await openPage({
      ...pageOptions,
      checkErrors: true,
      beforeGoto: async (page) => {
        await page.route("**/api/pane/conversation?*", (route) => route.fulfill({ json: conversation }));
      },
    }, async ({ page }) => {
      await page.getByText("blue", { exact: true }).waitFor();
      assert.deepEqual(await decoded(page, ".chat-turn-user .chat-user-images img"), [[48, 48]]);
      assert.deepEqual(await decoded(page, ".work-block-line .work-image img"), [[48, 48]]);
      if (evidence) {
        await shot(page, `grok-images-${label}.png`);
        await page.locator(".work-block-head").click();
        await page.locator(".work-row-head").first().click();
        assert.deepEqual(await decoded(page, ".chat-tool-images img"), [[48, 48]]);
        await shot(page, `grok-images-${label}-open.png`);
      }
      console.log(`PASS ${label}: a Grok prompt's picture and its read_file picture decode from the recorded session`);
    });
  }
  assert.deepEqual([...new Set(served)].sort(), [RED, BLUE].sort(), "only the two recorded pictures are fetched");
});
