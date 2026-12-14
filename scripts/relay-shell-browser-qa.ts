/**
 * The hosted shell in a real browser against a real PC: dist-shell/ served as Cloudflare Pages
 * would serve it (pages-static.ts) under its enforced policy, a real `createServer` on the
 * isolated herdr test session with its relay turned on, and the Bun relay (apps/relay/bun.ts) between
 * them.
 *
 * The shell accepts only a wss: relay, and the PC's server only a wss: relay origin, so both name
 * `wss://relay.test`: the server's outbound sockets reach the local relay through the service's
 * `connect` seam, and the browser's through Playwright's WebSocket routing, bridged here frame by
 * frame to the same relay.
 *
 * The sign-in screen and the signed-in Add a PC need the account service, which the shell offers on app.ovis.sh alone
 * (packages/account/service.ts shellAccountServiceOf): that part routes https://app.ovis.sh to the same built shell and
 * https://account.ovis.sh to the in-memory account service (packages/mux/account-service-fake.ts), which its PCs use too.
 *
 * Headless Chrome has no push service: each PC's server pushes to a fake one (apps/host/services/notify/push.fake.ts,
 * which decrypts what it gets as a browser would), and the page's PushManager hands over that
 * fake's subscription for its PC's scope.
 */
import "./test-herdr.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { herdrRpc, workspaceClose, workspaceCreate } from "../apps/host/herdr/client.ts";
import { shellContentSecurityPolicy } from "../apps/host/routes/static.ts";
import { REGIONAL_APPS } from "../packages/protocol/relay-regions.ts";
import { exportPublicKey, generateKeyPair } from "../packages/mux/relay-e2ee.ts";
import type { RelayOffer } from "../packages/mux/relay-offer.ts";
import { ADMISSION_MS, ASSIGNMENT_MS, PC_ANSWER_MS } from "../apps/web/src/lib/relay/channel.ts";
import { chromePath } from "./chrome-path.ts";
import { assertCspClean } from "./csp-violations.ts";
import { relayServerTree } from "./relay-browser-bridge.ts";
import { closeMarked } from "./relay-qa-teardown.ts";
import type { RelayServerTree } from "./relay-browser-bridge.ts";
import { openSettingsPage } from "./settings-page.ts";
import { accountQa } from "./relay-shell-qa-account.ts";
import { deferred, bounded, relayShellHarness } from "./relay-shell-qa-harness.ts";
import { pushQa } from "./relay-shell-qa-push.ts";
import { partUnits, scriptPart } from "./script-parts.ts";

export async function relayShellQa(tree: RelayServerTree): Promise<void> {
  // The remaining cross-version paths require direct pairing, without PC fingerprint confirmation.
  const prior = process.env["OVIS_ACCOUNT_OPENS_ALL"];
  process.env["OVIS_ACCOUNT_OPENS_ALL"] = "0";
  try { await legacyRelayShellQa(tree); }
  finally {
    if (prior === undefined) delete process.env["OVIS_ACCOUNT_OPENS_ALL"];
    else process.env["OVIS_ACCOUNT_OPENS_ALL"] = prior;
  }
}

async function legacyRelayShellQa(tree: RelayServerTree): Promise<void> {
  const h = await relayShellHarness(tree);
  const { repo, keep, shot, RELAY, OTHER_KEY, OTHER_ID, stateDir, service, pcConnections, app, base, devices,
    startPcRelay, stopPcRelay, restartRelay, shellDir, hostRequests, site, origin, serverOffer, offerUrl, scopeOf,
    scriptedPc, stateDir2, service2, app2, fakes, csp, report, note, seed, saved, open, state, inApp,
    pairedStraightIn, pairFrom } = h;
  try {
    await startPcRelay();
    h.browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox"] });
    const identity = await serverOffer();
    const ID = identity.server_id;
    const scope = scopeOf(ID);
    // adjacent short units share one guard (pcData, screens), so that the three parts run about as long as each other
    const units = partUnits();
    const pcData = units.next();

    // The terminal's own preference read must reach the PC, not the static shell host.
    if (pcData) {
      const workspace = await workspaceCreate({ cwd: stateDir, label: "relay-transport-parity" });
      const { context, page } = await open({ width: 1440, height: 900 });
      try {
        const preference = deferred<boolean>();
        const nativeApi: string[] = [];
        page.on("request", (request) => {
          if (new URL(request.url()).origin === origin && new URL(request.url()).pathname === "/api/herdr-ui") nativeApi.push(request.url());
        });
        await page.exposeFunction("qaHerdrUi", (value: boolean) => preference.resolve(value));
        await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
        await page.addInitScript(() => {
          const json = Response.prototype.json;
          Response.prototype.json = async function () {
            const body: unknown = await json.call(this);
            if (typeof body === "object" && body !== null && "copy_on_select" in body && typeof body.copy_on_select === "boolean") {
              const report = Reflect.get(window, "qaHerdrUi");
              await report(body.copy_on_select);
            }
            return body;
          };
        });
        await herdrRpc("pane.send_text", { pane_id: workspace.root_pane.pane_id, text: "printf '\\033[2J\\033[HRELAY_COPY_ON_SELECT\\n'\n" });
        const url = new URL(offerUrl(await serverOffer()));
        url.searchParams.set("pane", workspace.root_pane.pane_id);
        url.searchParams.set("view", "terminal");
        await page.goto(url.href);
        await page.getByRole("button", { name: "Pair", exact: true }).click();
        await pairedStraightIn(page);
        await inApp(page);
        assert.equal(await bounded(preference.promise, "the app consumed the PC's /api/herdr-ui answer"), true);
        assert.deepEqual(nativeApi, [], "/api/herdr-ui never went to the static shell host");
        const terminal = page.locator(".terminal-stack[data-pane-content] .xterm-screen");
        await terminal.waitFor();
        const box = await terminal.boundingBox();
        assert.ok(box);
        await shot(page, "transport-parity");
        await page.evaluate(() => navigator.clipboard.writeText(""));
        await page.mouse.move(box.x + 2, box.y + 8);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width - 8, box.y + box.height - 8, { steps: 8 });
        await page.mouse.up();
        await page.locator(".terminal-banner", { hasText: "copied to clipboard" }).waitFor();
        assert.match(await page.evaluate(() => navigator.clipboard.readText()), /RELAY_COPY_ON_SELECT/);
        const receipt = "transport parity: app consumed copy_on_select=true from the PC over the relay; zero shell-host /api/herdr-ui requests; terminal drag copied nonempty text";
        keep("fix-transport-parity.txt", `${receipt}\n`);
        note(receipt);
      } finally {
        const paired = await saved(page, ID);
        if (paired?.device_id) devices.revoke(paired.device_id);
        await closeMarked(context);
        await workspaceClose(workspace.workspace.workspace_id);
      }
    }

    // A PC's files, folders and names stay on the phone (#2599): a file opened in the app, in a tab
    // of its own and as a raw file, a link followed in that tab, and a reload of each, while the
    // shell host hears of nothing but the PC's id in the path. Only the page's fragment, which no
    // request carries, says what is open.
    if (pcData) {
      const folder = mkdtempSync(join(tmpdir(), "ovis-relay-private-folder-"));
      writeFileSync(join(folder, "private-notes.md"), "# Private notes\n\nSee [the other notes](other-notes.md).\n");
      writeFileSync(join(folder, "other-notes.md"), "# Other notes\n");
      const workspace = await workspaceCreate({ cwd: folder, label: "Private Plans" });
      const pane = workspace.root_pane.pane_id;
      const { context, page } = await open({ width: 1440, height: 900 });
      const from = hostRequests.length;
      try {
        await pairFrom(page, await serverOffer());
        await pairedStraightIn(page);
        await inApp(page);
        await page.locator(`.workspace-group[data-workspace=${JSON.stringify(workspace.workspace.workspace_id)}] .pane-select`).first().click();
        await page.locator(".header-files-button").click();
        await page.locator(".dir-browser-item.is-file", { hasText: "private-notes.md" }).click();
        await page.getByRole("heading", { name: "Private notes", exact: true }).waitFor();
        const raw = await page.getByRole("link", { name: "Open raw file", exact: true }).first().getAttribute("href");
        assert.ok(raw);
        const opened = context.waitForEvent("page");
        await page.getByRole("link", { name: "Open in a new tab", exact: true }).first().click();
        const reader = await opened;
        await reader.locator(".file-reader").waitFor();
        await reader.getByRole("heading", { name: "Private notes", exact: true }).waitFor();
        await shot(reader, "file-reader");
        await reader.getByRole("button", { name: /the other notes/ }).click();
        await reader.getByRole("heading", { name: "Other notes", exact: true }).waitFor();
        await reader.reload();
        await reader.getByRole("heading", { name: "Other notes", exact: true }).waitFor();
        const rawTab = await context.newPage();
        await rawTab.goto(new URL(raw, scope).href);
        await rawTab.locator(".file-reader").waitFor();
        await rawTab.waitForFunction(() => document.title.startsWith("private-notes.md"));
        await page.reload();
        await inApp(page);
        await page.getByRole("heading", { name: "Private notes", exact: true }).waitFor();
        const addresses = [page.url(), reader.url(), rawTab.url()];
        const seen = hostRequests.slice(from);
        const named = [folder, "private-notes", "other-notes", "private-plans", "Private Plans", pane];
        const leaked = seen.filter((line) => {
          const url = new URL(line.split(" ")[1] ?? "/", origin);
          const referer = /referer=(\S+)/.exec(line)?.[1];
          if (referer && new URL(referer).search !== "") return true;
          let decoded = line;
          try { decoded = decodeURIComponent(line.replace(/\+/g, " ")); } catch { /* left as it came */ }
          return named.some((part) => decoded.includes(part)) || ["read", "file", "machine", "ws", "pane", "cwd", "name"].some((key) => url.searchParams.has(key));
        });
        keep("task-16-file-paths.txt", `# requests the shell host received while a PC file was opened in the app, in its own tab, as a raw file, and reloaded (${seen.length})\n# folder: ${folder}\n# page addresses after: ${addresses.join("  ")}\n# leaked: ${leaked.length}\n${seen.join("\n")}\n`);
        assert.deepEqual(leaked, [], "no request to the shell host names the PC's file, folder, workspace or pane");
        for (const address of addresses) assert.equal(new URL(address).search, "", `the page's query names nothing: ${address}`);
        note(`file paths: app viewer, its own tab, a followed link, a raw tab and reloads -> ${seen.length} shell-host requests, none naming the file, folder, workspace or pane; addresses keep it in the fragment`);
      } finally {
        const paired = await saved(page, ID);
        if (paired?.device_id) devices.revoke(paired.device_id);
        await closeMarked(context);
        await workspaceClose(workspace.workspace.workspace_id);
        rmSync(folder, { recursive: true, force: true });
      }
    }

    if (units.next()) {
      for (const [device, width, height] of [["mobile", 390, 844], ["desktop", 1440, 900]] as const) {
        for (const theme of ["light", "dark"] as const) {
          const { context, page } = await open({ width, height, theme });
          const response = await page.goto(`${origin}/`);
          assert.equal(response?.headers()["content-security-policy"], shellContentSecurityPolicy(Object.values(REGIONAL_APPS)), "the front page carries the shell policy");
          assert.equal(await page.evaluate(() => document.documentElement.dataset["theme"]), theme);
          await state(page, "empty").waitFor();
          await page.getByRole("heading", { name: "Connect a PC" }).waitFor();
          assert.equal(await page.getByRole("button", { name: "Back" }).count(), 0, "the front page offers no Back");
          assert.deepEqual(await page.locator(".connect-start-tabs > button").evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("data-tab"))), ["relay", "tailscale", "ssh"], "the front page is Connect a PC's three tabs");
          assert.deepEqual(await page.locator('[data-tab-panel="relay"] button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-action"))), ["add-code", "add-link"], "a browser on an accountless relay offers a short code and a pairing link");
          assert.equal(await page.locator('[data-view="my-pcs"], .relay-add-saved-pc').count(), 0, "no list with nothing saved");
          await shot(page, `empty-${device}-${theme}`);
          await closeMarked(context);
        }
      }
      note("empty: front page without a saved PC (Connect a PC's tabs) at 390 and 1440, light and dark");
    }

    // (b) a damaged offer: the damaged screen, and not one request beyond this origin, not one socket
    if (units.next()) {
      const { context, page, bridge } = await open();
      const requests: string[] = [];
      page.on("request", (request) => requests.push(`${request.method()} ${request.url()}`));
      const before = `${scope}#offer=abc`;
      await page.goto(before);
      await state(page, "bad-offer").waitFor();
      await page.getByRole("heading", { name: "This pairing link is damaged" }).waitFor();
      const after = await page.evaluate(() => location.href);
      assert.equal(after, scope, "the fragment left the address bar");
      const foreign = requests.filter((line) => !line.includes(` ${origin}/`));
      assert.deepEqual(foreign, [], "every request stayed on the shell's origin");
      assert.deepEqual(bridge.sockets, [], "no relay socket for a damaged offer");
      await shot(page, "bad-offer");
      keep("task-16-bad-offer-requests.txt", `# every request the page made while showing the damaged-offer screen (${requests.length}); relay sockets: ${bridge.sockets.length}\n# origin: ${origin}\n${requests.join("\n")}\n`);
      keep("task-16-fragment.txt", `# the address before boot and after it\nbefore: ${before}\nafter:  ${after}\n`);
      note(`bad-offer: ${requests.length} requests, all on ${origin}; 0 relay sockets; address after boot ${after}`);
      await closeMarked(context);
    }

    const screens = units.next();
    if (screens) {
      const { context, page, bridge } = await open({ mode: "hold" });
      await page.addInitScript(() => {
        const json = Response.prototype.json;
        Response.prototype.json = async function () {
          const body: unknown = await json.call(this);
          if (typeof body === "object" && body !== null && "phase" in body && "sessions" in body && "relay" in body) {
            const counted = window as unknown as { qaRelayStatuses?: number };
            counted.qaRelayStatuses = (counted.qaRelayStatuses ?? 0) + 1;
          }
          return body;
        };
      });
      const relayStatuses = (): Promise<number> => page.evaluate(() => (window as unknown as { qaRelayStatuses?: number }).qaRelayStatuses ?? 0);
      const offer = await serverOffer();
      await page.goto(offerUrl(offer));
      await state(page, "confirm").waitFor();
      await shot(page, "confirm");
      await page.getByRole("button", { name: "Pair", exact: true }).click();
      await state(page, "connecting").waitFor();
      await page.getByRole("heading", { name: "Connecting to Desk PC…" }).waitFor();
      await shot(page, "connecting");
      const socket = await bounded(bridge.next(), "the shell's relay socket");
      assert.ok(socket.url.startsWith(`${RELAY}/v1/ws?server_id=${ID}&role=client&v=1`), socket.url);
      bridge.release.resolve();
      await bounded(socket.assigned, "the relay assigned the connection");
      await bounded(socket.pcAnswered, "the PC answered through the relay");
      await pairedStraightIn(page);
      await inApp(page);
      await pcConnections(1, "the earlier pages' connections closed");
      assert.equal(service.status().sessions, 1, "the PC counts one relay session");
      const paired = devices.list(null).filter((device) => device.via_relay);
      assert.equal(paired.length, 1, "the PC enrolled one relay device");
      assert.equal((await saved(page, ID))?.device_id, paired[0]!.id, "the phone saved the device id the PC gave it");
      await shot(page, "paired");
      note(`connecting -> paired: real Noise + mux through the relay; PC sessions=${service.status().sessions}; device ${paired[0]!.id} enrolled via relay`);
      const socketsBeforeRename = bridge.sockets.length;
      const renamed = await fetch(`${base}/api/devices/${paired[0]!.id}`, {
        method: "PATCH", headers: { origin: base, "content-type": "application/json", "x-herdr-machine": "1" },
        body: JSON.stringify({ label: "Renamed QA phone" }),
      });
      assert.equal(renamed.status, 200);
      assert.equal((await renamed.json() as { label: string }).label, "Renamed QA phone");
      const statusesBefore = await relayStatuses();
      await page.keyboard.press("ControlOrMeta+Shift+Comma");
      await openSettingsPage(page, "PCs & devices");
      await page.getByRole("button", { name: "Rename Renamed QA phone", exact: true }).waitFor();
      // the hosted shell offers no relay at all (a relayed phone can neither pair nor reset there:
      // relayOffered in components/ConnectPhoneDialog.tsx): no Ovis relay group in More settings, checked once the page consumed the relay status the group would follow,
      // plus two frames for its render
      await page.waitForFunction((seen) => ((window as unknown as { qaRelayStatuses?: number }).qaRelayStatuses ?? 0) > seen, statusesBefore);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const settings = page.locator(".settings-dialog");
      assert.equal(await settings.locator('[data-section="devices"]').count(), 1, "the shell's PCs & devices lists the devices");
      assert.equal(await settings.locator('[data-section="relay"]').count(), 0, "the hosted shell's PCs & devices has no Ovis relay group");
      assert.equal(await settings.getByRole("switch", { name: "Ovis relay", exact: true }).count(), 0, "no relay switch under the shell");
      note(`settings: Phone & devices in the shell lists the phone and has no relay group (relay statuses consumed: ${await relayStatuses()})`);
      await inApp(page);
      assert.equal(service.status().sessions, 1, "renaming keeps the admitted PC session");
      assert.equal(bridge.sockets.length, socketsBeforeRename, "renaming never reconnects the carrier");
      assert.equal((await saved(page, ID))?.device_id, paired[0]!.id, "renaming keeps the paired identity");
      await shot(page, "renamed");
      note("rename: real PATCH /api/devices/:id -> app stays mounted, one admitted session, same carrier and saved device; no identity-changed");
      // revoked on the PC: the session ends with auth_revoked, the app gives way to the screen, the key is gone
      devices.revoke(paired[0]!.id);
      await state(page, "revoked").waitFor();
      await page.getByRole("heading", { name: "This device was removed from Desk PC" }).waitFor();
      assert.equal(await page.locator(".app").count(), 0, "the app is unmounted once the PC turned the phone away");
      assert.equal(await saved(page, ID), null, "the revoked phone forgot its key");
      assert.equal(await page.getByRole("button", { name: "Try again" }).count(), 0, "no retry on a revocation");
      await shot(page, "revoked");
      await page.goto(scope);
      await state(page, "empty").waitFor();
      note("revoked: devices.revoke on the PC -> auth_revoked -> app unmounted, key deleted, next visit asks for a QR code");
      await closeMarked(context);
    }

    if (screens) {
      const { context, page, bridge } = await open({ clock: true, theme: "light" });
      await pairFrom(page, await serverOffer());
      await pairedStraightIn(page);
      await inApp(page);
      await bounded(bridge.next(), "the pairing socket");
      // Unload the paired app before stopping the PC, so it cannot race this visit with a reconnect.
      await page.goto("about:blank");
      await stopPcRelay();
      await page.goto(scope);
      const socket = await bounded(bridge.next(), "the shell's relay socket");
      const assignment = await bounded(socket.assigned, "the relay reports its PC observation");
      assert.ok(typeof assignment === "string", "the relay assignment is a text frame");
      const assigned: unknown = JSON.parse(assignment);
      assert.ok(assigned !== null && typeof assigned === "object" && "type" in assigned && assigned.type === "assigned"
        && "pc_online" in assigned && assigned.pc_online === false, "the real relay explicitly assigned the socket without the PC");
      await bounded(socket.answeredRelay, "the page took the relay's assignment with the PC away");
      await state(page, "pc-offline").waitFor();
      await page.getByRole("heading", { name: "Off", exact: true }).waitFor();
      await page.getByRole("button", { name: "Check again" }).waitFor();
      assert.equal(await state(page, "connecting").count(), 0, "Off and Check again show while the clock is still stopped");
      assert.equal(socket.ended, false, "showing Off leaves the assigned socket listening");
      await page.clock.runFor(PC_ANSWER_MS);
      await bounded(bridge.until(() => socket.ended), "the quiet socket closed at its deadline");
      assert.equal(await state(page, "pc-offline").count(), 1, "the quiet socket's deadline does not replace Off");
      assert.notEqual(await saved(page, ID), null, "an offline PC keeps the phone's key");
      await shot(page, "pc-offline");
      await startPcRelay();
      await page.getByRole("button", { name: "Check again" }).click();
      await state(page, "connecting").waitFor();
      await inApp(page);
      note("pc-offline: real relay assigned with pc_online:false -> Off and Check again without advancing the clock, still Off at the deadline; PC relay started again -> Check again -> app");
      await closeMarked(context);
    }

    if (screens) {
      const { context, page, bridge } = await open({ clock: true, mode: "silent" });
      await pairFrom(page, await serverOffer());
      await bounded(bridge.next(), "the shell's relay socket");
      await page.clock.runFor(ASSIGNMENT_MS - 1);
      assert.equal(await state(page, "connecting").count(), 1, "still connecting 1 ms before the relay's deadline");
      await page.clock.runFor(1);
      await state(page, "relay-unreachable").waitFor();
      await page.getByRole("heading", { name: "Could not reach this machine" }).waitFor();
      assert.equal(await page.locator(".relay-shell-detail").count(), 0, "a silent relay has no close code to show");
      await shot(page, "relay-silent");
      note(`relay-unreachable (silent): socket accepted, nothing assigned -> relay-unreachable at ${ASSIGNMENT_MS} ms, not pc-offline`);
      await closeMarked(context);
    }
    if (screens) {
      // the offer first: a PC whose relay is gone gives none (409 relay_offline), and its code outlives the relay
      const offer = await serverOffer();
      await h.relay!.stop();
      h.relay = null;
      const { context, page, bridge } = await open({ mode: "hold" });
      await pairFrom(page, offer);
      bridge.release.resolve();
      await state(page, "relay-unreachable").waitFor();
      await page.getByRole("heading", { name: "Could not reach this machine" }).waitFor();
      assert.equal(bridge.sockets.length, 1);
      await shot(page, "relay-unreachable");
      await restartRelay();
      await page.getByRole("button", { name: "Check again" }).click();
      await state(page, "connecting").waitFor();
      await pairedStraightIn(page);
      await inApp(page);
      assert.equal(bridge.sockets.length, 2, "Check again opened one more socket");
      note("relay-unreachable (stopped): connection refused -> relay-unreachable; relay restarted, PC reconnected, Check again -> app");
      await closeMarked(context);
    }

    if (screens) {
      const { context, page } = await open();
      const fresh = await serverOffer();
      const expired = devices.startPairing(Date.now() - 11 * 60_000).code;
      const enrolled = devices.list(null).length;
      await pairFrom(page, { ...fresh, code: expired });
      await state(page, "code-expired").waitFor();
      await page.getByRole("heading", { name: "That pairing code no longer works" }).waitFor();
      assert.equal(devices.list(null).length, enrolled, "an expired code enrolls nothing");
      assert.equal(await page.getByRole("button", { name: "Try again" }).count(), 0, "no retry on a dead code");
      await shot(page, "code-expired");
      note("code-expired: startPairing(now - 11 min) -> PAIR refused with auth_failed -> code-expired, nothing enrolled");
      await closeMarked(context);
    }

    if (screens) {
      const { context, page, bridge } = await open({ theme: "light" });
      await page.goto(scope);
      await state(page, "empty").waitFor();
      await seed(page, [{ server_id: ID, server_public_key: "not-the-offer's-key", name: "Desk PC" }]);
      const offer = await serverOffer();
      await page.goto(offerUrl(offer));
      await state(page, "confirm").waitFor();
      await page.getByRole("button", { name: "Pair", exact: true }).click();
      await state(page, "identity-changed").waitFor();
      await page.getByRole("heading", { name: "Desk PC has a new identity" }).waitFor();
      assert.deepEqual(bridge.sockets, [], "a changed identity is refused before any socket opens");
      await shot(page, "identity-changed");
      await page.getByRole("button", { name: "Forget this PC" }).click();
      await state(page, "forgotten").waitFor();
      await page.getByRole("heading", { name: "This phone forgot Desk PC" }).waitFor();
      assert.equal(await saved(page, ID), null, "forgetting removed the saved key");
      assert.deepEqual(bridge.sockets, [], "forgetting never pairs with the link whose key failed the check");
      assert.equal(await page.getByRole("button", { name: "Pair", exact: true }).count(), 0, "no Pair from that link");
      await shot(page, "forgotten");
      await pairFrom(page, await serverOffer());
      await pairedStraightIn(page);
      await inApp(page);
      assert.equal(bridge.sockets.length, 1, "the new QR code pairs over one socket");
      note("identity-changed: stale key refused with 0 sockets; Forget this PC -> forgotten, key gone, 0 sockets; a new QR code -> paired -> app");
      await closeMarked(context);
    }

    // (g2) a forged link: this PC's id with another key (an attacker's link). Refused before any
    // socket, every time it is opened, and the key saved from the PC's own pairing is left alone
    if (screens) {
      const { context, page, bridge } = await open({ theme: "light" });
      const forged: RelayOffer = { ...(await serverOffer()), server_public_key: exportPublicKey(generateKeyPair().publicKey) };
      const refused = async (attempt: string, from = 0): Promise<void> => {
        await state(page, "identity-changed").waitFor();
        await page.getByRole("heading", { name: "This link is not Desk PC's" }).waitFor();
        assert.equal(await page.getByRole("button", { name: "Pair", exact: true }).count(), 0, `no Pair on a forged link (${attempt})`);
        assert.equal(await page.getByRole("button", { name: "Forget this PC" }).count(), 0, `nothing to forget on a forged link (${attempt})`);
        assert.deepEqual(bridge.sockets.slice(from), [], `a forged link opens no socket (${attempt})`);
      };
      await page.goto(offerUrl(forged));
      await refused("opened");
      assert.equal(await saved(page, ID), null, "a forged link saves no key");
      await shot(page, "forged");
      await page.evaluate((hash) => { location.hash = hash; }, new URL(offerUrl(forged)).hash);
      await page.waitForFunction(() => location.hash === "");
      await refused("pasted again");
      await seed(page, [{ server_id: ID, server_public_key: identity.server_public_key, name: "Desk PC" }]);
      await page.goto(`${origin}/`);
      await state(page, "list").waitFor();
      await page.locator('[data-connection]:not([data-connection="checking"])').first().waitFor();
      const listed = bridge.sockets.length;
      await page.goto(offerUrl(forged));
      await refused("with the PC's key saved", listed);
      assert.notEqual(await saved(page, ID), null, "the key saved from the PC's own pairing stays");
      // a key saved from a forged link by an earlier build: this PC's page warns instead of connecting, and Forget removes it
      await seed(page, [{ server_id: ID, server_public_key: forged.server_public_key, name: "Desk PC", device_id: "forged-device" }]);
      await page.goto(scope);
      await state(page, "identity-changed").waitFor();
      await page.getByRole("heading", { name: "Desk PC has a new identity" }).waitFor();
      assert.deepEqual(bridge.sockets.slice(listed), [], "a forged saved key never connects");
      await page.getByRole("button", { name: "Forget this PC" }).click();
      await state(page, "forgotten").waitFor();
      assert.equal(await saved(page, ID), null, "Forget removed the forged saved key");
      note("forged link: PC id with another key -> identity-changed (own words), no Pair, no Forget, 0 sockets, nothing saved; pasted again -> the same; the PC's own saved key untouched; a forged saved key -> identity-changed, 0 sockets, Forget removes it");
      await closeMarked(context);
    }

    if (screens) {
      const pc = await scriptedPc("refuse", "Old PC");
      try {
        const { context, page } = await open();
        await pairFrom(page, pc.offer);
        await state(page, "needs-update").waitFor();
        await page.getByRole("heading", { name: "Update needed" }).waitFor();
        await shot(page, "needs-update");
        note("needs-update: SESSION_ERROR unsupported_version after a real handshake -> needs-update");
        await closeMarked(context);
      } finally { pc.stop(); }
    }

    if (screens) {
      const pc = await scriptedPc("stall", "Busy PC");
      try {
        const { context, page, bridge } = await open({ clock: true });
        await pairFrom(page, pc.offer);
        const socket = await bounded(bridge.next(), "the shell's relay socket");
        await bounded(socket.answeredPc, "the page took the scripted PC's handshake answer");
        await page.clock.runFor(ADMISSION_MS - 1);
        assert.equal(await state(page, "connecting").count(), 1, "still connecting 1 ms before the admission deadline");
        await page.clock.runFor(1);
        await state(page, "pc-unresponsive").waitFor();
        await page.getByRole("heading", { name: "Could not reach this machine" }).waitFor();
        await shot(page, "pc-unresponsive");
        note(`pc-unresponsive: handshake answered, HELLO never -> pc-unresponsive at ${ADMISSION_MS} ms, not pc-offline`);
        await closeMarked(context);
      } finally { pc.stop(); }
    }

    if (screens) {
      const { context, page, bridge } = await open({ width: 1440, height: 900 });
      await page.goto(`${origin}/`);
      await state(page, "empty").waitFor();
      await seed(page, [{ server_id: ID, server_public_key: identity.server_public_key, name: "Desk PC" }, { server_id: OTHER_ID, server_public_key: exportPublicKey(OTHER_KEY), name: "Laptop" }]);
      const launches: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame() && new URL(request.url()).pathname.startsWith("/s/")) launches.push(request.url());
      });
      await page.reload();
      await state(page, "list").waitFor();
      await page.waitForURL(`${origin}/#my-pcs`);
      await page.evaluate(() => { sessionStorage.clear(); localStorage.clear(); });
      await page.reload();
      await state(page, "list").waitFor();
      assert.deepEqual(launches, [], "reloading My PCs opened no PC");
      const rows = page.locator(".relay-shell-pc");
      assert.equal(await rows.count(), 2);
      // the list is in IndexedDB key order: the saved PCs' ids, not when they were saved
      const laptop = rows.filter({ hasText: "Laptop" });
      assert.equal(await laptop.getAttribute("href"), `/s/${OTHER_ID}/`);
      await shot(page, "list");
      // Laptop has no control peer. Hold the relay until Connecting is visible so a fast Off reply cannot race it.
      bridge.mode = "hold";
      await laptop.click();
      await page.waitForURL(scopeOf(OTHER_ID));
      await state(page, "connecting").waitFor();
      bridge.mode = "carry";
      bridge.release.resolve();
      await state(page, "pc-offline").waitFor();
      await page.getByRole("heading", { name: "Off", exact: true }).waitFor();
      await page.goBack();
      await state(page, "list").waitFor();
      await page.waitForURL(`${origin}/#my-pcs`);
      assert.deepEqual(launches, [scopeOf(OTHER_ID)], "only the row click opened a PC; Back stayed on the list");
      note("list: reload keeps both rows without launching; a click opens Laptop (Connecting before relay, Off after) and Back shows the list without another launch");
      await closeMarked(context);
    }

    if (screens) {
      const { context, page } = await open();
      const response = await page.goto(scope);
      assert.equal(response?.headers()["content-security-policy"], shellContentSecurityPolicy(Object.values(REGIONAL_APPS)));
      await state(page, "empty").waitFor();
      const facts = await page.evaluate(async (id) => {
        const registration = await navigator.serviceWorker.ready;
        const manifestLink = document.querySelector('link[rel="manifest"]') as HTMLLinkElement;
        const manifest = await (await fetch(manifestLink.href)).json() as Record<string, string>;
        const worker = await fetch(`/s/${id}/sw.js`);
        return {
          scope: new URL(registration.scope).pathname,
          script: new URL(registration.active?.scriptURL ?? registration.installing?.scriptURL ?? "").pathname,
          manifestHref: new URL(manifestLink.href).pathname,
          manifest: { id: manifest["id"], start_url: manifest["start_url"], scope: manifest["scope"] },
          workerType: worker.headers.get("content-type"),
          meta: document.querySelector('meta[name="ovis-shell"]')?.getAttribute("content") ?? null,
        };
      }, ID);
      assert.deepEqual(facts, {
        scope: `/s/${ID}/`, script: `/s/${ID}/sw.js`, manifestHref: `/s/${ID}/manifest.webmanifest`,
        manifest: { id: "./", start_url: "./", scope: "./" }, workerType: "text/javascript; charset=utf-8", meta: "relay",
      });
      keep("task-16-scope.txt", `# a PC's page in the hosted shell: what the browser registered and read\n${JSON.stringify(facts, null, 2)}\n`);
      note(`scope: worker ${facts.script} at ${facts.scope}; manifest ${facts.manifestHref} with id/start_url/scope ./`);
      await closeMarked(context);
    }

    if (units.next()) await pushQa(h);


    if (units.next()) {
      if (resolve(tree.dir) === resolve(repo)) await accountQa(h);
      else note("account: skipped against another server tree");
    }

    assertCspClean(csp, "the hosted shell under the enforced shell policy");
    note(`csp: ${csp.length} watched pages, every one served the policy, no violation`);
    keep("task-16-states.txt", `# relay-shell-browser-qa: dist-shell at ${origin} (scripts/pages-static.ts), PC ${base} (createServer, relay ${RELAY} bridged to the Bun relay)\n${report.join("\n")}\n`);
    console.log(report.join("\n"));
  } finally {
    if (h.browser) await closeMarked(h.browser);
    await site.stop(true);
    await service.shutdown();
    await service2.shutdown();
    await app.stop();
    await app2.stop();
    for (const fake of fakes) await fake.stop();
    await h.relay?.stop();
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(stateDir2, { recursive: true, force: true });
    rmSync(shellDir, { recursive: true, force: true });
  }
}

if (import.meta.main || scriptPart()) await relayShellQa(await relayServerTree());
