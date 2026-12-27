import type { Page } from "playwright-core";
import { PC_LIST_URL } from "../next/bridge/lib/relay/shellRoute.ts";

/** An explicit return to My PCs, rather than a new launch from a bare URL. */
export async function visitPcList(page: Page): Promise<void> {
  const list = new URL(PC_LIST_URL, page.url()).href;
  if (page.url() === list) await page.reload({ waitUntil: "domcontentloaded" });
  else await page.goto(list, { waitUntil: "domcontentloaded" });
}
