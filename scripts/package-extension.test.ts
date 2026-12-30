import { expect, it } from "bun:test";
import manifest from "../apps/browser-extension/manifest.json";
import { stageExtension } from "./package-extension.ts";

it("stages only the confirmed extension version for review, with no immediate release", async () => {
  const itemId = "abcdefghijklmnop".repeat(2), env = { CWS_PUBLISHER_ID: "123", CWS_ITEM_ID: itemId, CWS_ACCESS_TOKEN: "test" };
  const calls: string[] = [], archive = new Blob(["zip"]);
  let crxVersion = "wrong";
  const post = async (url: string, init: RequestInit) => {
    calls.push(url);
    if (url.endsWith(":upload")) return Response.json({ uploadState: "SUCCEEDED", crxVersion, itemId });
    expect(JSON.parse(init.body as string)).toEqual({ publishType: "STAGED_PUBLISH", blockOnWarnings: true });
    return Response.json({});
  };
  await expect(stageExtension(archive, {}, post)).rejects.toThrow("CWS_PUBLISHER_ID");
  await expect(stageExtension(archive, env, post)).rejects.toThrow("not confirmed");
  expect(calls).toHaveLength(1);
  crxVersion = manifest.version;
  await stageExtension(archive, env, post);
  expect(calls.slice(1)).toEqual(["https://chromewebstore.googleapis.com/upload/v2/publishers/123/items/" + itemId + ":upload", "https://chromewebstore.googleapis.com/v2/publishers/123/items/" + itemId + ":publish"]);
});
