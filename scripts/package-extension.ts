/** Build a clean store package. Network access requires the explicit --stage option. */
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import manifest from "../apps/browser-extension/manifest.json";
import { buildExtension } from "./build-extension.ts";

const STORE = "https://chromewebstore.googleapis.com";
type Post = (url: string, init: RequestInit) => Promise<Response>;

/** Chrome Web Store API v2. Never publish directly to people or skip review. */
export async function stageExtension(archive: Blob, env: NodeJS.ProcessEnv, post: Post = fetch): Promise<void> {
  const { CWS_PUBLISHER_ID: publisher, CWS_ITEM_ID: item, CWS_ACCESS_TOKEN: token } = env;
  if (!publisher || !/^[\w-]+$/.test(publisher) || !item || !/^[a-p]{32}$/.test(item) || !token) throw new Error("Set CWS_PUBLISHER_ID, CWS_ITEM_ID and CWS_ACCESS_TOKEN for the existing store listing.");
  const name = "/v2/publishers/" + publisher + "/items/" + item;
  const send = async (path: string, type: string, body: Blob | string): Promise<Response> => {
    const result = await post(STORE + path, { method: "POST", redirect: "error", headers: { Authorization: "Bearer " + token, "Content-Type": type }, body, signal: AbortSignal.timeout(120_000) });
    if (!result.ok) throw new Error("Chrome Web Store returned HTTP " + result.status + ". Check the developer dashboard.");
    return result;
  };
  const response = await send("/upload" + name + ":upload", "application/zip", archive);
  const uploaded = await response.json() as { uploadState?: string; crxVersion?: string; itemId?: string };
  if (uploaded.uploadState !== "SUCCEEDED" || uploaded.itemId !== item || uploaded.crxVersion !== manifest.version) throw new Error("Upload not confirmed for this version. Check its status in the developer dashboard before submitting.");
  await send(name + ":publish", "application/json", JSON.stringify({ publishType: "STAGED_PUBLISH", blockOnWarnings: true }));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 1 && args[0] === "--stage")) throw new Error("Usage: bun run package:extension [--stage]");
  const work = mkdtempSync(join(tmpdir(), "ovis-store-")), output = join(import.meta.dir, "..", "dist-extension.zip");
  try {
    const folder = join(work, "extension"), archive = join(work, "store.zip");
    await buildExtension(folder);
    const zip = Bun.spawnSync(["zip", "-Xqr", archive, "."], { cwd: folder, stdin: "ignore" });
    if (zip.exitCode !== 0) throw new Error("Could not package the extension with zip");
    copyFileSync(archive, output);
    console.log("Packaged Ovis for Chrome " + manifest.version + " at " + output);
    if (args.length) {
      await stageExtension(Bun.file(archive), process.env);
      console.log("Submitted for review. Release manually in the developer dashboard after approval.");
    }
  } finally { rmSync(work, { recursive: true, force: true }); }
}
