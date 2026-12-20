import { setShellRoute } from "./shellRoute.ts";
import { prepareHandoff } from "./pairingHandoff.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createElement, isValidElement, type ReactNode } from "react";
import { openPage } from "../page.fixture.ts";
import { ACCOUNT_FEATURE, RELAY_PROTOCOL } from "../../../../../packages/mux/relay-mux.ts";
import { encodeOffer } from "../../../../../packages/mux/relay-offer.ts";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { RelayShell, type RelayShellProps } from "../../components/RelayShell.tsx";
import { ReadyCheckpoint } from "../../components/RelayShellScreens.tsx";
import { myPcs } from "../account/myPcs.ts";
import { memoryAccountStore } from "../../../../../packages/account/store.ts";
import { SettingsProvider } from "../settings.ts";
import { nativeTransport, setTransport } from "../transport.ts";
import type { RelayDevice, ShellDeviceStore } from "./device.ts";
import { mountRelayShell } from "./shell.tsx";
import { createShellTestPage } from "./shell.fixture.ts";
import { RelayTransport } from "./transport.ts";

let waiting: (() => void)[] = [];
/** Told by every fake of a pairing when what it holds changes: a render, a request or a store write. */
const changed = (): void => { for (const wake of waiting.splice(0)) wake(); };
/**
 * Settles once `holds`, looked at again at each change a fake tells of. The enrollment signs, which settles on no turn
 * of this thread, so no count of turns bounds it: the test's own timeout does, which no faked clock holds.
 */
async function until(holds: () => boolean | Promise<boolean>): Promise<void> {
  for (;;) {
    // asked for before the look, so a change while an async look runs wakes the next one
    const next = new Promise<void>((resolve) => { waiting.push(resolve); });
    if (await holds()) return;
    await next;
  }
}

describe("account pairing completion", () => {
  let browser: ReturnType<typeof createShellTestPage>;
  const transports: RelayTransport[] = [];
  beforeEach(() => { browser = createShellTestPage(); browser.setVisibility("hidden"); });
  afterEach(() => { for (const transport of transports.splice(0)) transport.close(); setTransport(nativeTransport); browser.dispose(); waiting = []; });

  async function pairing(introduction?: () => Response, options: { readonly code?: string; readonly outdatedFirst?: boolean } = {}) {
    const identity = generateKeyPair();
    const offer = { v: 1 as const, server_id: deriveServerId(identity.publicKey), server_public_key: exportPublicKey(identity.publicKey), relay: "wss://relay.ovis.sh", name: "Desk", ...(options.code === undefined ? {} : { code: options.code }) };
    const accountStore = memoryAccountStore();
    await accountStore.set("session", { service: "https://account.ovis.sh", account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
    const key = await accountStore.key();
    const devices = new Map<string, RelayDevice>([[offer.server_id, { ...offer, device_id: "12".repeat(8), private_key: key.private_key, public_spki: key.public_spki, label: "Phone" }]]);
    const store: ShellDeviceStore = {
      get: async (id) => devices.get(id), list: async () => [...devices.values()], remove: async (id) => { devices.delete(id); }, removeRow: async (id, row) => { if (devices.get(id)?.device_id !== row) return false; devices.delete(id); return true; },
      update: async (id, change) => { const device = change(devices.get(id)); devices.set(id, device); changed(); return device; },
    };
    const enrollment = Promise.withResolvers<Response>();
    let enrolls = 0, linked = false, apps = 0, opens = 0;
    let response = enrollment.promise;
    class Admitted extends RelayTransport {
      closed = false;
      override close() { this.closed = true; super.close(); }
      readonly version = options.outdatedFirst && opens++ === 0 ? "0.1.0" : "1.0.0";
      override get server() { return { version: this.version, relayProtocol: RELAY_PROTOCOL, features: [ACCOUNT_FEATURE] }; }
      override async renew() {}
      override async fetch(path: string) {
        try { return this.answer(path); } finally { changed(); }
      }
      answer(path: string) {
        if (this.closed) throw new TypeError("Enrollment connection was closed");
        switch (path) {
          case "/api/account/status": return Response.json({ account: linked ? "acct-test" : null, unlinked: [], removals: [], enrolling: true });
          case "/api/account/link": linked = true; return Response.json({});
          case "/api/account/enroll": enrolls++; return response;
          case "/api/account/introduction": return introduction?.() ?? Response.json({ pcs: [{ ...offer, server_id: deriveServerId(other.publicKey), server_public_key: exportPublicKey(other.publicKey) }] });
          default: throw new TypeError(`Unexpected PC request: ${path}`);
        }
      }
    }
    const other = generateKeyPair();
    let props: RelayShellProps | undefined;
    const kinds: string[] = [];
    const render = (node: ReactNode): void => {
      if (!isValidElement<{ readonly children?: ReactNode }>(node)) throw new TypeError("Missing shell element");
      if (node.type === RelayShell && isValidElement<RelayShellProps>(node)) { props = node.props; kinds.push(node.props.state.kind); changed(); return; }
      render(node.props.children);
    };
    const current = (): RelayShellProps => { if (!props) throw new TypeError("Shell not rendered"); return props; };
    if (options.code === undefined) setShellRoute({ handoff: await prepareHandoff(accountStore, offer, { sheet: { mode: "new", server_id: offer.server_id } }) });
    const mountAt = (entryUrl: string) => mountRelayShell({
      container: Object.create(null), entryUrl, shellVersion: "1.0.0", store, accountStore,
      accountService: "https://account.ovis.sh", accountFetch: async () => Response.json({ pcs: [] }),
      createRoot: () => ({ render, unmount() {} }), renderApp: () => { apps++; changed(); return { render() {}, unmount() {} }; },
      pendingPush: { get: async () => undefined, clear: async () => {} }, navigate() {}, checkPc: async () => ({ kind: "offline", reason: "relay" }),
      open: async () => { const opened = new Admitted(offer); transports.push(opened); return opened; },
    });
    await mountAt(encodeOffer(offer, "https://app.ovis.sh"));
    await until(() => { const state = current().state; return state.kind === "confirm" && state.account !== "checking"; });
    current().onPair();
    if (options.outdatedFirst) {
      await until(() => { const state = current().state; return state.kind === "outdated" && state.update.phase === "manual"; });
      current().onRetry();
    }
    await until(() => enrolls > 0);
    const rows = async () => myPcs([], await store.list(), { now: Date.now(), accountKey: key.public_spki, account: "acct-test" });
    const pcPage = `https://app.ovis.sh/s/${offer.server_id}/`;
    return { current, enrollment, rows, mountAt, pcPage, kinds, enrolls: () => enrolls, apps: () => apps, retrySuccess: () => { response = Promise.resolve(Response.json({ results: [] })); } };
  }

  it("enters the PC as soon as a sheet join is admitted, with no Ready screen, and finishes the account's part behind it", async () => {
    const run = await pairing();
    expect(run.apps()).toBe(1);
    expect(run.kinds).not.toContain("ready");
    expect((await run.rows())[0]?.enrollment).toBe("pending");
    run.enrollment.resolve(Response.json({ results: [] }));
    await until(async () => (await run.rows())[0]?.enrollment === "complete");
    expect(run.apps()).toBe(1);
    expect(run.kinds).not.toContain("ready");
  });

  it("opens a saved PC that is still joining the account without stopping at Ready", async () => {
    const run = await pairing();
    expect((await run.rows())[0]?.enrollment).toBe("pending");
    await run.mountAt(run.pcPage);
    await until(() => run.apps() === 2);
    expect(run.kinds).not.toContain("ready");
  });

  it("completes a successful enrollment when there are no peer PCs to introduce", async () => {
    const run = await pairing(() => Response.json({ pcs: [] }));
    run.enrollment.resolve(Response.json({ results: [] }));
    await until(async () => (await run.rows())[0]?.enrollment !== "pending");
    expect((await run.rows())[0]?.enrollment).toBe("complete");
    expect(run.kinds).not.toContain("ready");
  });

  it.each(["rejection", "timeout"] as const)("records a %s on the row behind the open PC, then stops the next open at Ready with Try again", async (failure) => {
    const run = await pairing();
    if (failure === "timeout") run.enrollment.reject(new DOMException("private enrollment diagnostic", "TimeoutError"));
    else run.enrollment.resolve(Response.json({ error: { code: "account_unavailable", message: "private enrollment diagnostic" } }, { status: 503 }));
    await until(async () => (await run.rows())[0]?.enrollment === "failed");
    expect((await run.rows())[0]).toMatchObject({ paired: true, linked: false, enrollment: "failed" });
    expect(run.apps()).toBe(1);
    expect(run.kinds).not.toContain("ready");
    await run.mountAt(run.pcPage);
    await until(() => { const state = run.current().state; return state.kind === "ready" && state.enrollment === "failed"; });
    const state = run.current().state;
    expect(JSON.stringify(state)).not.toContain("private enrollment diagnostic");
    const checkpointPage = openPage("https://app.ovis.sh/");
    try {
      await checkpointPage.render(createElement(SettingsProvider, { children: createElement(ReadyCheckpoint, { open() {}, cancel() {}, retry() {}, ...(state.kind === "ready" ? { state } : {}) }) }));
      expect(checkpointPage.window.document.body.textContent ?? "").toContain("Try again");
    } finally {
      await checkpointPage.close();
    }
    expect(run.apps()).toBe(1);
    run.retrySuccess();
    run.current().onRetry();
    await until(() => { const current = run.current().state; return current.kind === "ready" && typeof current.enrollment === "object" && current.enrollment.state === "complete"; });
    expect(run.apps()).toBe(1);
    run.current().onOpenPc?.();
    expect(run.apps()).toBe(2);
  });

  it.each([
    ["a local pairing without a code", {}],
    ["a link with a code", { code: "123456" }],
    ["a local pairing after the outdated PC's Try again", { outdatedFirst: true }],
  ] as const)("finishes without reading introductions or polling for a member's approval: %s", async (_what, options) => {
    let introductions = 0;
    const run = await pairing(() => { introductions++; return Response.json({ pcs: [] }); }, options);
    run.enrollment.resolve(Response.json({ results: [] }));
    await until(async () => (await run.rows())[0]?.enrollment !== "pending");
    expect((await run.rows())[0]?.enrollment).toBe("complete");
    expect(introductions).toBe(0);
    expect(run.apps()).toBe(1);
  });

});
