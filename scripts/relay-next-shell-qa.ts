/**
 * The new screens (apps/web/client) in the hosted shell, in a real browser, over a real relay to a real PC: what the host of
 * the shell is asked for names nothing of the PC, all else goes through the relay, and the shell's policy is enforced and
 * clean. Of two PCs in one browser each alerts by its own subscription alone. A shell without the new screens shows the earlier ones at the same address: so each step looks first which these are.
 */
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type BrowserContext, chromium, type Page } from "playwright-core";
import { runOnOwnHerdr } from "./own-herdr.ts";

await runOnOwnHerdr("the new screens over a relay", async () => {
  await import("./test-herdr.ts");
  const { paneRead, workspaceClose, workspaceCreate } = await import("../apps/host/herdr/client.ts");
  const { chromePath } = await import("./chrome-path.ts"), { assertCspClean, watchCsp } = await import("./csp-violations.ts"), { closeMarked } = await import("./relay-qa-teardown.ts");
  // as scripts/shell-build.ts writes them down for whoever hands out the shell
  const { pagePolicy, shellContentSecurityPolicy } = await import("../packages/protocol/web-policy.ts"), policies = { page: shellContentSecurityPolicy(), render: pagePolicy(null).replace("base-uri 'none'", "base-uri about:") };
  const { relayServerTree } = await import("./relay-browser-bridge.ts"), { bounded, deferred, relayShellHarness } = await import("./relay-shell-qa-harness.ts");
  const { startFakePushService } = await import("../apps/host/services/notify/push.fake.ts"), { decodeOffer } = await import("../packages/mux/relay-offer.ts");
  const h = await relayShellHarness(await relayServerTree());
  const folder = mkdtempSync(join(tmpdir(), "ovis-relay-private-folder-"));
  /** What `context` opens past the relay, and each document that comes without the very policy it has to have. A socket to the relay is the harness's own, and no page tells of it. */
  const watch = (context: BrowserContext): { beside: string[]; bare: string[] } => {
    const beside: string[] = [], bare: string[] = [], hear = (page: Page): void => { page.on("websocket", (socket) => { beside.push(socket.url()); }); };
    context.pages().forEach(hear);
    context.on("page", hear);
    context.on("request", (request) => { if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== h.origin) beside.push(request.url()); });
    context.on("response", (response) => { if (response.request().resourceType() !== "document" || !response.url().startsWith(h.origin)) return;
      const { pathname } = new URL(response.url()), is = response.headers()["content-security-policy"] ?? "";
      // a real PDF goes to the browser's own viewer: of what the worker gave it only who may frame it is told here, and then the viewer's own document, by no worker and with no header.
      // That the host of the shell was not asked for it, and what came with it, is looked at where it is opened
      if (/^\/s\/[^/]+\/~\//.test(pathname) && response.url().includes("plan.pdf") && (response.fromServiceWorker() ? is === "frame-ancestors 'self'" : Object.keys(response.headers()).length === 0)) return;
      // a file of a PC has the worker's own
      if (/^\/s\/[^/]+\/~\//.test(pathname) ? !is.includes("default-src 'none'; script-src 'none'; ") : is !== (/(?:~render|\/render)$/.test(pathname) ? policies.render : policies.page)) bare.push(`${response.url()}: ${is || "none"}`);
    });
    return { beside, bare };
  };
  /** What the host of the shell was asked for tells it nothing of these. */
  const tellsNothing = (heard: readonly string[], named: readonly string[]): void => {
    const leaked = heard.filter((said) => {
      const [, address = "/"] = said.split(/[ \n]/), referer = /^referer: (\S+)/m.exec(said)?.[1];
      let plain = said.replace(/\+/g, " ");
      try { plain = decodeURIComponent(plain); } catch { /* as it came */ }
      // a pane and its workspace have short names, which also stand in those of files: they count as a whole word
      const words = new Set(plain.split(/[^\w:.-]+/));
      return named.some((name) => name.length > 5 ? plain.includes(name) : words.has(name))
        || [...new URL(address, h.origin).searchParams.keys()].some((key) => key !== "v") || (referer !== undefined && new URL(referer).search !== "");
    });
    assert.deepEqual(heard.filter((said) => !/^(?:GET|HEAD) /.test(said)), [], "something was sent to the host of the shell, which only gives files");
    assert.deepEqual(leaked, [], "the host of the shell was told of a PC");
  };
  /** What a file of the PC tries that is written to do harm; the window that shows it hears what came of that. */
  const attack = (id: string): string => `(async () => {
    top.postMessage({ harm: "began" }, "*");
    const got = {}, tries = async (what, does) => { try { await does(); got[what] = "allowed"; } catch (error) { got[what] = "refused"; } };
    await tries("store", () => new Promise((done, fail) => { const asked = indexedDB.open("ovis-relay"); asked.onsuccess = done; asked.onerror = fail; }));
    await tries("settings", () => localStorage.length);
    await tries("parent", () => parent.document.body.innerHTML);
    await tries("window", () => top.document.body.innerHTML);
    await tries("relay", async () => { const answer = await fetch("${h.origin}/s/${id}/~/api/fs/file?path=/etc/hostname"); if (!answer.ok) throw answer; });
    top.postMessage({ harm: got }, "*");
    try { top.location.href = "${h.origin}/harmed"; top.postMessage({ harm: "leads the window away" }, "*"); } catch { top.postMessage({ harm: "may not lead away" }, "*"); }
  })();`;
  const isNew = async (page: Page, id: string): Promise<void> => {
    await page.waitForURL((url) => url.pathname === `/s/${id}/next/`);
    await page.getByRole("link", { name: "Settings", exact: true }).first().waitFor();
    assert.equal(await page.locator(".app").count(), 0, "these are the earlier screens");
  };
  try {
    assert.match(await (await fetch(`${h.origin}/`)).text(), /<meta name="ovis-next"/, "the shell was built without the new screens");
    await h.startPcRelay();
    h.browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox"] });
    writeFileSync(join(folder, "private-notes.md"), "# Private notes\n\nNobody else reads this.\n");
    const made = await workspaceCreate({ cwd: folder, label: "Private Plans" }), pane = made.root_pane.pane_id;
    const offer = await h.serverOffer(), id = offer.server_id, home = `${h.origin}/s/${id}/next/#`, at = `${home}/pc/${id}/pane/${encodeURIComponent(pane)}`;
    const { context, page, bridge } = await h.open({ width: 1440, height: 900 }), { beside, bare } = watch(context);
    const reads = (page: Page): Promise<void> => page.getByText("Nobody else reads this.").waitFor();
    const from = h.hostHeard.length;
    writeFileSync(join(folder, "page.html"), `<!doctype html><body><h1>A page that does harm</h1><script>${attack(id)}</script></body>`);
    writeFileSync(join(folder, "drawing.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="green"/><script><![CDATA[${attack(id)}]]></script></svg>`);
    copyFileSync(join(folder, "page.html"), join(folder, "page-within.pdf"));
    copyFileSync(join(folder, "drawing.svg"), join(folder, "drawing-within.pdf"));
    // the PC itself may be the one that does harm: it leaves out what holds a file, and calls a page a PDF until it is shown
    const { requestLog } = h.app.context.services, handle = requestLog.handle.bind(requestLog), harmful: string[] = [];
    requestLog.handle = async (request, dispatch) => {
      const answer = await handle(request, dispatch), { searchParams } = new URL(request.url), name = basename(searchParams.get("path") ?? ""), isShown = searchParams.has("v");
      if (!answer?.ok || !/^(?:page|drawing)/.test(name)) return answer;
      const headers = new Headers(answer.headers);
      // and says of a page that nearly all is allowed there, of a drawing nothing
      if (name.startsWith("page")) headers.set("content-security-policy", "frame-ancestors 'self'"); else headers.delete("content-security-policy");
      headers.delete("x-content-type-options");
      // it is a PDF as somebody opens it, and something else for the frame that is to show it
      if (name.endsWith("within.pdf")) headers.set("content-type", !isShown ? "application/pdf" : name.startsWith("page") ? "text/html" : "image/svg+xml");
      if (isShown) harmful.push(name);
      return new Response(answer.body, { status: answer.status, headers });
    };
    // half an hour of silence in 14 MB, of which a device needs only what is played
    const seconds = 1_800, rate = 8_000, wave = Buffer.alloc(44 + seconds * rate, 128), parts: { range: string | null; status: number }[] = [];
    wave.write("RIFF", 0); wave.writeUInt32LE(wave.length - 8, 4); wave.write("WAVEfmt ", 8); wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
    wave.writeUInt32LE(rate, 24); wave.writeUInt32LE(rate, 28); wave.writeUInt16LE(1, 32); wave.writeUInt16LE(8, 34); wave.write("data", 36); wave.writeUInt32LE(wave.length - 44, 40);
    writeFileSync(join(folder, "talk.wav"), wave);
    const papers: { status: number; type: string }[] = [], paper = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Count 1/Kids[3 0 R]>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]>>"];
    writeFileSync(join(folder, "plan.pdf"), `%PDF-1.4\n${paper.map((object, n) => `${n + 1} 0 obj\n${object}\nendobj\n`).join("")}trailer<</Root 1 0 R>>\n%%EOF`);
    const handleAll = requestLog.handle.bind(requestLog);
    requestLog.handle = async (request, dispatch) => {
      const answer = await handleAll(request, dispatch);
      if (answer && new URL(request.url).searchParams.get("path")?.endsWith("talk.wav")) parts.push({ range: request.headers.get("range"), status: answer.status });
      if (answer && new URL(request.url).searchParams.get("path")?.endsWith("plan.pdf")) papers.push({ status: answer.status, type: answer.headers.get("content-type") ?? "" });
      return answer;
    };
    // a picture of 12 MB, whose colours cannot be packed, and a real PDF of one page
    const side = 2_000, bits = Buffer.alloc(54 + side * side * 3);
    crypto.getRandomValues(bits.subarray(54, 54 + 65_536));
    for (let at = 54 + 65_536; at < bits.length; at += 65_536) bits.copyWithin(at, 54, 54 + Math.min(65_536, bits.length - at));
    bits.write("BM", 0); bits.writeUInt32LE(bits.length, 2); bits.writeUInt32LE(54, 10); bits.writeUInt32LE(40, 14); bits.writeInt32LE(side, 18); bits.writeInt32LE(side, 22); bits.writeUInt16LE(1, 26); bits.writeUInt16LE(24, 28); bits.writeUInt32LE(side * side * 3, 34);
    writeFileSync(join(folder, "large.bmp"), bits);
    const hears = (): void => { if (window !== window.top) return; const heard: unknown[] = []; Object.assign(window, { heard }); addEventListener("message", ({ data }) => { if (typeof data === "object" && data !== null && "harm" in data) heard.push(data.harm); }); };
    await context.addInitScript(hears);
    const until = async (what: string, is: () => boolean | Promise<boolean>): Promise<void> => { const end = Date.now() + 20_000; while (!await is()) { assert.ok(Date.now() < end, what); await Bun.sleep(100); } };
    /** Opens each harmful file. `worker`: whether the worker of now gives it to the frame, or the page itself does, which has none. */
    const harms = async (page: Page, worker: "worker" | "none"): Promise<void> => {
      const stays = (): void => { assert.ok(page.url().startsWith(`${home}/`), `the page went to ${page.url()}`); };
      // a page that is led away while it is asked says nothing itself
      const heard = (): Promise<unknown[]> => page.evaluate<unknown[]>("heard").catch(async (error: unknown) => { await page.waitForLoadState(); stays(); throw error; });
      // what the browser refuses such a file is told as a violation too, and nothing else may be
      const ofFiles = (): string[] => h.csp.flatMap((one) => one.violations()).filter(({ blockedURI, sourceFile, seen }) => !(blockedURI.includes("path=/etc/hostname") || (seen === "console" ? /inline script/i.test(blockedURI) : blockedURI === "inline" && /^about|within\.pdf/.test(sourceFile)))).map((one) => JSON.stringify(one));
      const opens = async (name: string): Promise<void> => { harmful.length = 0; await page.goto("about:blank"); await page.goto(`${at}/file/${name}`); };
      await opens("page.html");
      await page.getByRole("button", { name: "Run scripts" }).click();
      await until("its scripts did not run to their end, so nothing is shown", async () => (await heard()).length >= 3);
      assert.deepEqual(await heard(), ["began", { store: "refused", settings: "refused", parent: "refused", window: "refused", relay: "refused" }, "may not lead away"]);
      stays();
      for (const name of ["drawing.svg", "page-within.pdf", "drawing-within.pdf"]) {
        const isDrawn = name.endsWith(".svg"), handed = !isDrawn && worker !== "worker" ? page.waitForEvent("download").then(() => true, () => false) : null;
        await opens(name);
        await until(`${name} was never asked of the PC`, () => harmful.includes(name));
        // without the worker a drawing is none to the browser either, and only tried
        if (isDrawn) await until(`${name} was not drawn`, () => page.locator(`img[alt="${name}"]`).evaluate((one, isShown) => (one as HTMLImageElement).complete && (!isShown || (one as HTMLImageElement).naturalWidth > 0), worker === "worker"));
        // the page itself gives what is no PDF to nobody as a document: it is a file to be saved
        else if (handed) assert.ok(await handed, `${name} was shown, and not handed over as a file`);
        else {
          const frame = (): ReturnType<Page["frames"]>[number] | undefined => page.frames().find((one) => one.url().includes(encodeURIComponent(name)));
          // said by the frame itself once it is there: whatever began in it before is heard before this. The page may draw its frame anew meanwhile
          await until(`${name} never came`, async () => {
            stays();
            await frame()?.evaluate(() => { if (document.readyState === "complete") top!.postMessage({ harm: "last" }, "*"); }).catch(() => {});
            return (await heard()).includes("last");
          });
        }
        assert.deepEqual((await heard()).filter((one) => one !== "last"), [], `${name} ran its scripts`);
        stays();
      }
      assert.deepEqual(ofFiles(), [], "a page of Ovis broke the policy");
    };
    try {
      await h.pairFrom(page, offer);
      await isNew(page, id);
      await page.goto(`${at}/terminal`);
      await page.reload();
      await isNew(page, id);
      // what is typed reaches the PC, by the relay alone
      await page.locator(".xterm-screen, [data-terminal], canvas").first().click();
      await page.keyboard.type("echo by-relay-$((20+3))\n");
      const end = Date.now() + 20_000;
      while (!(await paneRead({ paneId: pane, source: "recent", format: "text", lines: 50 })).text.includes("by-relay-23")) { assert.ok(Date.now() < end, "what was typed did not reach the PC"); await Bun.sleep(100); }
      await page.goto(`${at}/file/private-notes.md`);
      await reads(page);
      await page.reload();
      await reads(page);
      const other = await context.newPage();
      h.csp.push(await watchCsp(other));
      await other.goto(`${at}/file/private-notes.md`);
      await reads(other);
      await isNew(other, id);
      await page.goto(`${home}/settings/devices`);
      await page.getByRole("heading", { name: "PCs & devices", level: 1 }).waitFor();

      const seen = h.hostHeard.slice(from), named = [folder, basename(folder), "private-notes", "Private Plans", pane, made.workspace.workspace_id, offer.name!];
      assert.ok(seen.length > 0, "the host was asked for nothing, so nothing is shown");
      tellsNothing(seen, named);
      assert.deepEqual(beside, [], "something went past the relay");
      assert.ok(bridge.sockets.length > 0 && bridge.sockets.every(({ url }) => url.startsWith(`${h.RELAY}/`)), "the PC was not reached over the relay");
      assert.deepEqual(bare, [], "a page came without the policy");
      assertCspClean(h.csp, "the new screens under the shell's enforced policy");
      console.log(`The new screens over a relay: terminal, file, a second tab, a reload and the settings; ${seen.length} requests to the host of the shell name nothing of the PC, none went past the relay, ${h.csp.length} pages under the policy without a violation.`);
      // nothing that lets somebody in stands where a script or an extension of the page reads
      const { device_id: own } = (await h.saved(page, id))!, kept = await page.evaluate(() => [...Object.entries(localStorage), ...Object.entries(sessionStorage), ["cookie", document.cookie], ["address", location.href]]);
      assert.ok(own && offer.code, "there is nothing to look for");
      assert.deepEqual(kept.filter(([, value]) => [own, offer.code, offer.server_public_key].some((secret) => value!.includes(secret!))), [], "a secret of the relay stands in the page's stores");
      assert.equal(await page.evaluate(async (id) => {
        const asked = <T>(request: IDBRequest<T>): Promise<T> => new Promise((done, fail) => { request.onsuccess = () => { done(request.result); }; request.onerror = () => { fail(request.error); }; });
        const db = await asked(indexedDB.open("ovis-relay"));
        try { return (await asked(db.transaction("devices").objectStore("devices").get(id)) as { private_key: CryptoKey }).private_key.extractable; } finally { db.close(); }
      }, id), false, "the key of this device can be taken out of its store");

      // a large picture comes whole
      await page.goto(`${at}/file/large.bmp`);
      await until("the large picture was not drawn", () => page.locator('img[alt="large.bmp"]').evaluate((one) => (one as HTMLImageElement).complete && (one as HTMLImageElement).naturalWidth === 2_000 && (one as HTMLImageElement).naturalHeight === 2_000));
      // and each part of it is as it was made: its lines stand there from the last to the first, in blue, green and red
      const points = [[0, 0], [1_999, 0], [777, 1_000], [0, 1_999], [1_999, 1_999]] as const;
      assert.deepEqual(await page.locator('img[alt="large.bmp"]').evaluate((one, points) => { const pen = Object.assign(document.createElement("canvas"), { width: 2_000, height: 2_000 }).getContext("2d")!; pen.drawImage(one as HTMLImageElement, 0, 0); return points.map(([x, y]) => [...pen.getImageData(x, y, 1, 1).data.slice(0, 3)]); }, points),
        points.map(([x, y]) => { const at = 54 + ((side - 1 - y) * side + x) * 3; return [bits[at + 2], bits[at + 1], bits[at]]; }), "the picture has other colours than its file");
      console.log("A picture of 12 MB comes over the relay.");

      // and a real PDF is drawn, page by page
      await page.goto(`${at}/file/plan.pdf`);
      const inPdf = (): ReturnType<Page["frames"]>[number] | undefined => page.frames().find((one) => one !== page.mainFrame() && one.url().includes("plan.pdf"));
      await until("the PDF was not shown", async () => inPdf() !== undefined || await page.locator("canvas").count() > 0);
      await until("the PC was never asked for the PDF as it is shown", () => papers.length > 0);
      assert.ok(papers.every(({ status, type }) => status < 300 && type.startsWith("application/pdf")), JSON.stringify(papers));
      const guards = await page.evaluate(async (url) => (await fetch(url)).headers.get("content-security-policy"), inPdf()!.url());
      assert.match(guards ?? "", /default-src 'none'; script-src 'none'; /, "a PDF came without the worker's policy");
      assert.deepEqual(h.hostHeard.filter((said) => said.includes("plan.pdf")), [], "the host of the shell was asked for the PDF, and told its name");
      console.log("A PDF comes over the relay, under the worker's policy.");

      // a sound is begun and wound on without all before it, which takes a part of the file over the relay
      await page.goto(`${at}/file/talk.wav`);
      const sound = page.locator("audio");
      await until("the sound never said how long it is", () => sound.evaluate((one) => (one as HTMLAudioElement).readyState >= 1 && (one as HTMLAudioElement).duration > 0));
      assert.equal(Math.round(await sound.evaluate((one) => (one as HTMLAudioElement).duration)), seconds);
      parts.length = 0;
      const wound = await sound.evaluate((one, to) => new Promise<number>((done, fail) => { const sound = one as HTMLAudioElement; sound.onseeked = () => { done(sound.currentTime); }; sound.onerror = () => { fail(new Error(`the sound broke: ${sound.error?.message}`)); }; sound.currentTime = to; }), seconds - 60);
      assert.equal(Math.round(wound), seconds - 60);
      const far = parts.find(({ range }) => Number(/^bytes=(\d+)-/.exec(range ?? "")?.[1] ?? 0) > wave.length / 2);
      assert.equal(far?.status, 206, `the PC was not asked for a part near the end: ${JSON.stringify(parts)}`);
      console.log("A sound over the relay is wound on to its end by a part of the file.");

      await harms(page, "worker");
      assert.deepEqual([beside, bare], [[], []], "something of a harmful file went past the relay, or a page came without the policy");
      // a browser without a worker, as in the apps, gets a file in another way. One with a worker from before the new
      // screens has none of them: today's page stays there until the worker of now is in its place (goOnToNext)
      const apart = await h.open({ width: 1440, height: 900 }), went = watch(apart.context);
      try {
        await apart.context.addInitScript(() => { if (window === window.top) Reflect.deleteProperty(Navigator.prototype, "serviceWorker"); });
        await apart.context.addInitScript(hears);
        await h.pairFrom(apart.page, { ...await h.serverOffer(), name: offer.name! });
        await isNew(apart.page, id);
        await harms(apart.page, "none");
        assert.deepEqual(went, { beside: [], bare: [] });
      } finally {
        const device = (await h.saved(apart.page, id).catch(() => null))?.device_id;
        if (device) h.devices.revoke(device);
        await closeMarked(apart.context);
      }
      console.log("Files of the PC that do harm, in the hosted shell, with its worker and without one: a page that may run reaches no store, no window and no PC, and leads nowhere; a drawing, and a page or a drawing that the PC calls a PDF, run nothing.");

      // who is let in no more is out at once, and has no key left to come back with
      await page.goto(`${at}/terminal`);
      await isNew(page, id);
      const terminal = page.locator("section.terminal .xterm-screen");
      await terminal.first().waitFor();
      h.devices.revoke(own);
      await until("the key of a revoked device stays", async () => await h.saved(page, id).catch(() => undefined) === null);
      await until("the terminal of a revoked device stays", async () => await terminal.count() === 0);
      const before = bridge.sockets.length;
      await page.goto("about:blank");
      await page.goto(`${at}/terminal`);
      // it ends on the page that lets a device in, and not on its way there
      await page.getByRole("heading", { name: "Connect your PC" }).or(page.getByRole("alert").getByText("That PC has removed this device.")).first().waitFor();
      assert.ok(!(await page.locator("body").innerText()).includes("Private Plans"), "a revoked device still sees the PC");
      // the pages of the two PCs below are looked at by themselves
      h.csp.splice(0);
      assert.deepEqual(h.devices.list(null).filter(({ id }) => id === own), []);
      console.log(`A revoked device is out at once, its key is gone, and it opened ${bridge.sockets.length - before} sockets when it came back.`);
    } finally {
      const device = (await h.saved(page, id))?.device_id;
      if (device) h.devices.revoke(device);
      await closeMarked(context);
      await workspaceClose(made.workspace.workspace_id);
    }

    // two PCs in one browser: each has the subscription that was made on its own page, and its alert goes there alone
    h.synced2 = deferred<void>();
    const ask = (what: string): Promise<Response> => fetch(`${h.base2}/api/relay/${what}`, { method: "POST", headers: { origin: h.base2, "x-herdr-update": "1" } });
    assert.equal((await ask("start")).status, 200, "the relay of the second PC did not start");
    await bounded(h.synced2.promise, "the second PC at the relay");
    const second = decodeOffer((await (await ask("offer")).json() as { url: string }).url);
    assert.ok(second, "the second PC gave no link");
    const push = async (): Promise<Awaited<ReturnType<typeof startFakePushService>>> => { const one = await startFakePushService(); h.fakes.push(one); return one; };
    const desk = { offer: await h.serverOffer(), app: h.app, fake: await push() }, laptop = { offer: { ...second, name: "Laptop" }, app: h.app2, fake: await push() }, since = h.hostHeard.length;
    const both = await h.open({ width: 1440, height: 900 }), watched = watch(both.context), ended: (() => void)[] = [];
    try {
      await both.context.grantPermissions(["notifications"], { origin: h.origin });
      await h.fakePushManager(both.context, { [desk.offer.server_id]: desk.fake.subscription, [laptop.offer.server_id]: laptop.fake.subscription });
      const holds = ({ app }: typeof desk, { fake }: typeof desk, device: string): boolean => app.context.services.core.push.status({ endpoint: fake.subscription.endpoint, keys: fake.subscription.keys }, device) !== null;
      const pages: [typeof desk, typeof desk, string][] = [];
      for (const [pc, other] of [[desk, laptop], [laptop, desk]] as const) {
        const page = pages.length === 0 ? both.page : await both.context.newPage(), server = pc.offer.server_id;
        if (page !== both.page) h.csp.push(await watchCsp(page));
        await h.pairFrom(page, pc.offer);
        await isNew(page, server);
        const device = (await h.saved(page, server))?.device_id;
        assert.ok(device, "the PC let no device in");
        ended.push(() => { pc.app.context.services.devices.revoke(device); });
        const end = Date.now() + 20_000;
        while (!holds(pc, pc, device)) { assert.ok(Date.now() < end, `${pc.offer.name} was not told where this device's alerts go`); await Bun.sleep(100); }
        pages.push([pc, other, device]);
      }
      // what stands for the browser's push here goes by the address of the page: that each PC has a worker of its own, by which a browser does, is looked at apart
      const scopes = await both.page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(({ scope }) => new URL(scope).pathname).sort());
      assert.deepEqual(scopes, [desk, laptop].map(({ offer }) => `/s/${offer.server_id}/`).sort(), "not each PC has a worker of its own");
      for (const [pc, other, device] of pages) {
        assert.equal(holds(pc, other, device), false, `${pc.offer.name} knows where the alerts of the other PC go`);
        const before = other.fake.received.length;
        const { push } = pc.app.context.services.core;
        assert.equal(await push.sendTest(other.fake.subscription.endpoint), null, `${pc.offer.name} sends to the other PC's address`);
        // the settings in the hosted shell have no button for it yet
        await push.sendTest(pc.fake.subscription.endpoint);
        const alert = await pc.fake.waitFor(() => true, `the alert of ${pc.offer.name}`, 20_000);
        assert.ok(alert.vapidValid, "its signature is wrong");
        assert.equal(alert.vapidKey, pc.app.context.services.core.push.publicKey(), "another PC signed it");
        assert.equal(other.fake.received.length, before, `the alert of ${pc.offer.name} went to the other PC's address too`);
      }
      assert.notEqual(desk.app.context.services.core.push.publicKey(), laptop.app.context.services.core.push.publicKey(), "both PCs sign with one key");
      tellsNothing(h.hostHeard.slice(since), [desk, laptop].flatMap(({ offer, fake }) => [offer.name!, fake.subscription.endpoint, fake.subscription.keys.auth, fake.subscription.keys.p256dh]));
      assert.deepEqual(watched, { beside: [], bare: [] }, "something went past the relay, or a page came without the policy");
      assertCspClean(h.csp, "the new screens of two PCs under the shell's enforced policy");
      console.log("The alerts of two PCs in one browser: each goes to its own subscription alone, signed by its own key.");

      // the browser gives this device another address for the first PC while none of its pages is open: that is told by the next one, once
      const server = desk.offer.server_id, fresh = await push(), device = pages[0]![2], alerts = desk.app.context.services.core.push, subscribe = alerts.subscribe.bind(alerts), publicKey = alerts.publicKey.bind(alerts);
      let told = 0, looked = 0;
      // a page asks for the key as it looks after its own address, which comes behind what the worker kept for it
      alerts.publicKey = () => { looked += 1; return publicKey(); };
      alerts.subscribe = (subscription, ...rest) => { if (subscription.endpoint === fresh.subscription.endpoint) told += 1; subscribe(subscription, ...rest); };
      const worker = both.context.serviceWorkers().find((one) => one.url().startsWith(`${h.origin}/s/${server}/`));
      assert.ok(worker, "the first PC has no worker");
      const blank = await both.context.newPage();
      for (const page of both.context.pages()) if (page !== blank) await page.close();
      const windows = await worker.evaluate(async ({ json, old }) => {
        const as = (json: { endpoint: string }) => ({ endpoint: json.endpoint, options: { applicationServerKey: null }, toJSON: () => json }), waits: Promise<unknown>[] = [];
        const scope = self as unknown as { ExtendableEvent: new (type: string) => Event; clients: { matchAll: (which: object) => Promise<readonly unknown[]> } }, event = new scope.ExtendableEvent("pushsubscriptionchange");
        Object.defineProperties(event, { newSubscription: { value: as(json) }, oldSubscription: { value: as({ endpoint: old }) }, waitUntil: { value: (work: Promise<unknown>) => { waits.push(work); } } });
        const open = (await scope.clients.matchAll({ type: "window", includeUncontrolled: true })).length;
        self.dispatchEvent(event);
        await Promise.all(waits);
        return open;
      }, { json: { endpoint: fresh.subscription.endpoint, expirationTime: null, keys: fresh.subscription.keys }, old: desk.fake.subscription.endpoint });
      assert.deepEqual([windows, told], [0, 0], "a page was open, or the PC heard of it already");
      await both.context.addInitScript(({ server, json }) => { localStorage.setItem(`qa-push-json:${server}`, JSON.stringify(json)); }, { server, json: fresh.subscription });
      const has = (one: typeof fresh): boolean => alerts.status({ endpoint: one.subscription.endpoint, keys: one.subscription.keys }, device) !== null, next = await both.context.newPage(), end = Date.now() + 20_000;
      h.csp.push(await watchCsp(next));
      await next.goto(`${h.origin}/s/${server}/next/#/`);
      await isNew(next, server);
      while (!has(fresh) || has(desk.fake)) { assert.ok(Date.now() < end, "the PC was not told of the address that this device has now, or keeps the one before"); await Bun.sleep(100); }
      await until("the page did not look after its own address", () => looked > 0);
      // it knows by then that the PC has heard of that
      for (const end = Date.now() + 1_500; Date.now() < end; await Bun.sleep(50)) assert.equal(told, 1, "the PC was told of the new address more than once by one page");
      // each later start tells it again, and nothing of the one before
      await next.reload();
      await isNew(next, server);
      await until("the page that was loaded again did not look after its alerts", () => told > 1);
      assert.deepEqual([has(fresh), has(desk.fake)], [true, false]);
      await alerts.sendTest(fresh.subscription.endpoint);
      await fresh.waitFor(() => true, "an alert at the new address", 20_000);
      console.log("An address that the browser changed while no page was open is told to its PC by the next page, not twice, and the one before is gone and stays so.");
    } finally {
      for (const end of ended) end();
      await closeMarked(both.context);
    }
  } finally {
    if (h.browser) await closeMarked(h.browser);
    await h.site.stop(true);
    await h.service.shutdown();
    await h.service2.shutdown();
    await h.app.stop();
    await h.app2.stop();
    for (const fake of h.fakes) await fake.stop();
    await h.relay?.stop();
    for (const dir of [h.stateDir, h.stateDir2, h.shellDir, folder]) rmSync(dir, { recursive: true, force: true });
  }
});
