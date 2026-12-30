/** An Ovis is told from any other site by what it says to anybody, and by its page: no agent works in one in a browser of its person's (packages/browser/gate.ts). */
import { expect, it } from "bun:test";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";
import { SAYS_OVIS, SHOWS_OVIS } from "../../../packages/browser/gate.ts";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { withTestServer } from "../server-test-helpers.ts";
import { staticSite } from "./static.ts";

it("says that it is one to whoever comes, let in or not", async () => {
  for (const token of ["", "a-secret-of-its-own"]) await withTestServer({ token }, async (server) => {
    const at = `http://127.0.0.1:${server.port}`;
    // from this PC, and from another device
    for (const headers of [{}, { "x-forwarded-for": "100.64.0.9" }]) {
      const says = await runInNewContext(SAYS_OVIS, { fetch: (path: string, more: RequestInit) => fetch(new URL(path, at), { ...more, headers }), location: new URL(at), AbortSignal }) as unknown;
      expect([token, headers, says]).toEqual([token, headers, [at, true]]);
    }
  });
});

it("shows it in the head of each page that it may begin with, as it is served, also under the name that somebody has given it", () => withTempDir("ovis-shows-", async (dir) => {
  const site = staticSite(dir), before = process.env["OVIS_APP_NAME"];
  try {
    for (const name of [undefined, "laptop"]) for (const page of ["index.html", "first.html"]) {
      if (name === undefined) delete process.env["OVIS_APP_NAME"]; else process.env["OVIS_APP_NAME"] = name;
      copyFileSync(join(import.meta.dir, "../../web/client", page), join(dir, "index.html"));
      const window = new Window({ url: "https://agents.example.org/pane/1" }), html = await (await site("/pane/1")).text();
      window.document.write(html);
      expect([name, page, html.includes("laptop"), await runInNewContext(SHOWS_OVIS, { document: window.document, location: window.location })]).toEqual([name, page, name !== undefined, ["https://agents.example.org", true]]);
    }
  } finally { if (before === undefined) delete process.env["OVIS_APP_NAME"]; else process.env["OVIS_APP_NAME"] = before; }
}));

it("shows it by each mark alone, as earlier ones have but one of them, and no other page does", async () => {
  const shows = async (head: string): Promise<unknown> => {
    const window = new Window({ url: "https://site.test/" });
    window.document.write(`<!doctype html><html><head>${head}</head><body></body></html>`);
    return runInNewContext(SHOWS_OVIS, { document: window.document, location: window.location });
  };
  const icon = '<link rel="icon" href="/favicon.ico?v=sheep1" sizes="32x32" />', mark = '<meta name="ovis-new-first" content="1" />';
  expect(await Promise.all([icon, mark, '<title>Ovis</title><link rel="icon" href="/favicon.ico" />'].map(shows))).toEqual([["https://site.test", true], ["https://site.test", true], ["https://site.test", null]]);
});
