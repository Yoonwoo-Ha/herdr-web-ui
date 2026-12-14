import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { FakeAccountService } from "../../../../../packages/mux/account-service-fake.ts";
import { ACCOUNT_FEATURE, RELAY_PROTOCOL } from "../../../../../packages/mux/relay-mux.ts";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { newRecordId, signAccountRecord } from "../../../../../packages/crypto/account-records.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { AccountPcError, planEnroll, rememberDevice } from "../account/join.ts";
import { memoryAccountStore, newKey, type AccountKey, type AccountSession, type AccountStore } from "../../../../../packages/account/store.ts";
import { DEVICES_CHANGED_EVENT } from "../useRelay.ts";
import { createAccountController, type EnrollOptions } from "./accountController.ts";
import { AdmissionRefusedError } from "./firstLink.ts";
import { offerOf } from "./shellState.ts";
import { enrollmentOf, type RelayDevice, type SavedDevice, type ShellDeviceStore } from "./device.ts";
import { createShellTestPage } from "./shell.fixture.ts";
import { RelayTransport } from "./transport.ts";

/**
 * Pins what one enrollment (accountController's enroll and the enrollOwned it runs) does, in the order it does it: every
 * write to the device store, every request to the account service (with the sign-in whose token it carries and the key it
 * names), every request to the PC and which connection it went on, every connection opened, renewed or closed, every
 * `view.changed`, and when the pairing is told it is settled.
 */
describe("enrollOwned, as the controller runs it", () => {
  let browser: ReturnType<typeof createShellTestPage>;
  const transports: RelayTransport[] = [];
  const controllers: ReturnType<typeof createAccountController>[] = [];
  const cleanups: (() => void)[] = [];
  beforeEach(() => { browser = createShellTestPage(); browser.setVisibility("hidden"); });
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    for (const controller of controllers.splice(0)) controller.dispose();
    for (const transport of transports.splice(0)) transport.close();
    browser.dispose();
  });

  interface Options {
    /** whether the PC is in the account (its status names it) */
    readonly linked?: boolean;
    /** this client brings the PC into the account (a planned enroll): it lists the PC and enrolls it */
    readonly planned?: boolean;
    /** the saved row carries a key of its own, not the account key */
    readonly ownKey?: boolean;
    readonly addAtPc?: true;
    /** the PC refuses a link: it lets devices in by the account's signed list alone */
    readonly pinned?: true;
    /** the PC speaks no account protocol */
    readonly noAccountFeature?: true;
    /** the PC answers its enroll with 503 */
    readonly enrollFails?: true;
    /** a PC path whose answer waits for `held` */
    readonly held?: string;
    /** an own sign-in 30 days old, with the key it registered, on a service with key proofs */
    readonly old?: true;
    /** the account service the controller is built with; undefined is the test service */
    readonly accountService?: null;
    /** answers the re-post of an admission */
    readonly admissionAnswer?: (sent: number) => Response | undefined;
  }

  async function fixture(options: Options = {}) {
    const trace: string[] = [];
    const identity = generateKeyPair();
    const offer = { v: 1 as const, server_id: deriveServerId(identity.publicKey), server_public_key: exportPublicKey(identity.publicKey), relay: "wss://relay.invalid", name: "Desk" };
    const memory = memoryAccountStore();
    // the account key, which a test may replace (a leave in another tab stored a new one)
    let replacedKey: AccountKey | undefined;
    const accountStore: AccountStore = { ...memory, key: () => replacedKey === undefined ? memory.key() : Promise.resolve(replacedKey) };
    let ahead = 0;
    const service = new FakeAccountService(() => Date.now() + ahead);
    const tokens = new Map<string, string>();
    const signIn = (name: string, extra: Partial<AccountSession> = {}): AccountSession => {
      const token = service.issueToken("account");
      tokens.set(token, name);
      return { service: "https://account.invalid", account: "account", provider: "github", access_token: token, refresh_token: name, expires_at: Date.now() + 3_600_000, ...extra };
    };
    const first = signIn("first", options.old ? { sign_in_id: "this-sign-in", signed_in_at: Date.now() - 30 * 86_400_000 } : {});
    const later = signIn("later", { sign_in_id: "later" });
    await accountStore.set("session", first);
    if (options.old) {
      service.opensAll = true;
      service.listProofRequired = false;
      const registered = await newKey();
      await accountStore.set("signin_key", { account: "account", sign_in_id: "this-sign-in", key: registered, no: service.registerSessionKey(first.access_token, registered.public_spki, "Phone") });
      ahead = 30 * 86_400_000;
    }
    const key = await accountStore.key();
    const own = await memoryAccountStore().key();
    const other = await newKey();
    const keys = new Map<string, string>([[key.public_spki, "account-key"], [own.public_spki, "own-key"], [other.public_spki, "other-key"]]);
    const named = (spki: string | undefined): string => spki === undefined ? "-" : keys.get(spki) ?? "unknown-key";
    const original: RelayDevice = options.ownKey
      ? { ...offer, device_id: "12".repeat(8), private_key: own.private_key, public_spki: own.public_spki, label: "Phone" }
      : { ...offer, device_id: "12".repeat(8), private_key: key.private_key, public_spki: key.public_spki, label: "Phone", account: "account" };
    const devices = new Map([[offer.server_id, original]]);
    const row = (device: RelayDevice | undefined): string => device === undefined ? "none"
      : `enrollment=${enrollmentOf(device) ?? "-"}@${(device as SavedDevice).account_enrollment?.account ?? "-"} account=${device.account ?? "-"} key=${named(device.public_spki)} pending=${named(device.pending_key?.public_spki)}`;
    const store: ShellDeviceStore = {
      get: async (id) => devices.get(id), list: async () => [...devices.values()],
      remove: async (id) => { devices.delete(id); },
      removeRow: async (id, deviceId) => { if (devices.get(id)?.device_id !== deviceId) return false; devices.delete(id); return true; },
      update: async (id, change, source) => {
        source?.assert(devices.get(source.serverId));
        const next = change(devices.get(id));
        devices.set(id, next);
        trace.push(`write ${row(next)}`);
        return next;
      },
    };
    const records: { readonly id: string }[] = [];
    for (let index = 0; index < 2; index++) {
      const peerKey = await memoryAccountStore().key();
      const record = await signAccountRecord({ v: 1, kind: "add", account: "account", key: peerKey.public_spki, label: "Other device", role: "drive", issued_at: new Date().toISOString(), id: newRecordId(), signer: key.public_spki }, key.private_key);
      await rememberDevice(accountStore, record);
      records.push(record);
    }
    if (options.planned !== false) await planEnroll(accountStore, offer.server_id, "account");
    let linked = options.linked ?? true;
    const held = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const answer = (path: string): Response => {
      switch (path) {
        case "/api/account/status": return Response.json({ account: linked ? "account" : null, unlinked: [], removals: [], enrolling: options.planned !== false, ...(options.addAtPc ? { pc_add_required: true } : {}) });
        case "/api/account/link": if (options.pinned) return Response.json({ error: { code: "list_followed" } }, { status: 409 }); linked = true; return Response.json({});
        case "/api/account/enroll":
          if (options.enrollFails) return Response.json({ error: { code: "account_unavailable" } }, { status: 503 });
          return Response.json({ results: records.map((record) => ({ id: record.id, outcome: "applied" })) });
        default: throw new TypeError("Unexpected PC request: " + path);
      }
    };
    let opens = 0;
    class Traced extends RelayTransport {
      constructor(target: RelayOffer, readonly name: string) { super(target); }
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL, features: options.noAccountFeature ? [] : [ACCOUNT_FEATURE] }; }
      override async renew() { trace.push(`renew ${this.name}`); }
      override close() { trace.push(`close ${this.name}`); super.close(); }
      override async fetch(path: string) {
        trace.push(`pc ${this.name} ${path}`);
        if (path === options.held) { reached.resolve(); await held.promise; }
        return answer(path);
      }
    }
    const open = async (target: RelayOffer = offer) => {
      if (target.server_id !== offer.server_id) throw new TypeError("Unexpected peer connection");
      const transport = new Traced(offer, `own${++opens}`);
      trace.push(`open ${transport.name}`);
      transports.push(transport);
      return transport;
    };
    const opened = (): RelayTransport => { const transport = new Traced(offer, "opened"); transports.push(transport); return transport; };
    let admissions = 0;
    const accountFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const route = `${init?.method ?? "GET"} ${url.pathname.replace(offer.server_id, "<pc>")}`;
      const bearer = /^Bearer (\S+)$/.exec(new Headers(init?.headers).get("authorization") ?? "")?.[1];
      const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
      trace.push(`svc ${route} as ${bearer === undefined ? "-" : tokens.get(bearer) ?? "unknown"}${route === "POST /v1/admissions" ? ` key=${named(String(body?.key))}` : ""}`);
      if (route === "POST /v1/admissions") { admissions++; return options.admissionAnswer?.(admissions) ?? Response.json({}); }
      return service.fetch(input, init);
    };
    const onDevicesChanged = (): void => { trace.push("devices-changed"); };
    window.addEventListener(DEVICES_CHANGED_EVENT, onDevicesChanged);
    cleanups.push(() => window.removeEventListener(DEVICES_CHANGED_EVENT, onDevicesChanged));
    const controller = createAccountController({
      container: Object.create(null), entryUrl: "https://app.ovis.invalid", renderApp: () => { throw new TypeError("No app here"); },
      store, accountStore, accountService: options.accountService === null ? null : "https://account.invalid", accountProviders: ["github"], open, accountFetch,
    }, { active: () => true, changed: async () => { trace.push("changed"); }, outdated: () => new Set() });
    controllers.push(controller);
    // the view signed in, as the page draws it before a pairing: its rows are read again after each step
    await controller.load(null);
    trace.length = 0;
    return {
      controller, trace, store, devices, original, accountStore, key, other, first, later, service, open, opened, held, reached,
      enroll: (fresh: boolean, enrollOptions: EnrollOptions = {}) => controller.enroll(opened(), offer.server_id, fresh, { ...enrollOptions, settled: () => { trace.push("settled"); enrollOptions.settled?.(); } }),
      replaceKey: (next: AccountKey) => { replacedKey = next; },
      marked: (): RelayOffer => { const { name: _name, ...rest } = offerOf(original); return { ...rest, code: "123456", admission: 1 }; },
    };
  }
  type Run = Awaited<ReturnType<typeof fixture>>;

  describe("a completed enrollment", () => {
    it("of a new pairing with a PC in the account: writes, sends and announcements in order", async () => {
      const run = await fixture();
      expect(await run.enroll(true)).toEqual({ state: "complete", admitted: 2 });
      expect(run.trace).toEqual([
        "write enrollment=pending@account account=account key=account-key pending=-",
        "svc GET /v1/pcs as first",
        "changed",
        "open own1",
        "pc own1 /api/account/status",
        "renew opened",
        "svc PUT /v1/pcs/<pc> as first",
        "settled",
        "open own2",
        "svc GET /v1/pcs as first",
        "pc own2 /api/account/status",
        "pc own2 /api/account/enroll",
        "close own2",
        "write enrollment=complete@account account=account key=account-key pending=-",
        "svc GET /v1/pcs as first",
        "changed",
        "close own1",
      ]);
    });

    it("of a saved pairing it links: the link carries the account key, and the listing the enrollment's sign-in", async () => {
      const run = await fixture({ linked: false, ownKey: true });
      expect(await run.enroll(false)).toEqual({ state: "complete", admitted: 2 });
      expect(run.trace).toEqual([
        "pc opened /api/account/status",
        "svc GET /v1/pcs as first",
        "renew opened",
        "write enrollment=-@- account=- key=own-key pending=account-key",
        "pc opened /api/account/link",
        "write enrollment=-@- account=account key=account-key pending=-",
        "svc PUT /v1/pcs/<pc> as first",
        "renew opened",
        "devices-changed",
        "settled",
        "open own1",
        "svc GET /v1/pcs as first",
        "pc own1 /api/account/status",
        "pc own1 /api/account/enroll",
        "close own1",
        "write enrollment=complete@account account=account key=account-key pending=-",
        "svc GET /v1/pcs as first",
        "changed",
      ]);
      expect(run.devices.get(run.original.server_id)).toMatchObject({ account: "account", public_spki: run.key.public_spki, private_key: run.key.private_key });
    });

    it("of a saved pairing of a PC already in the account writes nothing to the directory", async () => {
      const run = await fixture({ planned: false });
      expect(await run.enroll(false)).toEqual({ state: "complete" });
      expect(run.trace).toEqual([
        "pc opened /api/account/status",
        "settled",
        "write enrollment=complete@account account=account key=account-key pending=-",
        "svc GET /v1/pcs as first",
        "changed",
      ]);
    });

    it.each(["confirmed", "unconfirmed"] as const)("of a new pairing from an old own sign-in proves its key only when a confirm named the sign-in (%s)", async (confirm) => {
      const run = await fixture({ old: true });
      const consent = confirm === "confirmed" ? await run.accountStore.get("session") : undefined;
      expect(await run.enroll(true, { consent })).toEqual({ state: "complete", admitted: 2 });
      expect(run.trace).toEqual(confirm === "confirmed" ? [
          "write enrollment=pending@account account=account key=account-key pending=-",
          "svc GET /v1/pcs as first",
          "changed",
          "open own1",
          "pc own1 /api/account/status",
          "renew opened",
          "svc GET /v1/pcs as first",
          "svc POST /v1/pcs/challenge as first",
          "svc PUT /v1/pcs/<pc> as first",
          "settled",
          "open own2",
          "svc GET /v1/pcs as first",
          "pc own2 /api/account/status",
          "pc own2 /api/account/enroll",
          "close own2",
          "write enrollment=complete@account account=account key=account-key pending=-",
          "svc GET /v1/pcs as first",
          "changed",
          "close own1",
        ] : [
          "write enrollment=pending@account account=account key=account-key pending=-",
          "svc GET /v1/pcs as first",
          "changed",
          "open own1",
          "pc own1 /api/account/status",
          "renew opened",
          "svc PUT /v1/pcs/<pc> as first",
          "settled",
          "open own2",
          "svc GET /v1/pcs as first",
          "pc own2 /api/account/status",
          "pc own2 /api/account/enroll",
          "close own2",
          "write enrollment=complete@account account=account key=account-key pending=-",
          "svc GET /v1/pcs as first",
          "changed",
          "close own1",
        ]);
    });

    it("under the sign-in a confirm named, once it is the stored one", async () => {
      const run = await fixture();
      await run.accountStore.set("session", run.later);
      expect(await run.enroll(true, { consent: run.later })).toEqual({ state: "complete", admitted: 2 });
      expect(run.trace).toEqual([
        "write enrollment=pending@account account=account key=account-key pending=-",
        "changed",
        "svc GET /v1/pcs as later",
        "changed",
        "open own1",
        "pc own1 /api/account/status",
        "renew opened",
        "svc PUT /v1/pcs/<pc> as later",
        "settled",
        "open own2",
        "svc GET /v1/pcs as later",
        "pc own2 /api/account/status",
        "pc own2 /api/account/enroll",
        "close own2",
        "write enrollment=complete@account account=account key=account-key pending=-",
        "svc GET /v1/pcs as later",
        "changed",
        "close own1",
      ]);
    });
  });

  describe("an enrollment that stays local", () => {
    const local: readonly [string, Options, (run: Run) => Promise<EnrollOptions>][] = [
      ["a confirm that said a key of its own", {}, async () => ({ consent: null })],
      ["a confirm that named another sign-in", {}, async (run) => ({ consent: run.later })],
      ["a PC with no account protocol", { noAccountFeature: true }, async () => ({})],
      ["no sign-in stored", {}, async (run) => { await run.accountStore.set("session", undefined); return {}; }],
      ["no saved pairing", {}, async (run) => { run.devices.delete(run.original.server_id); return {}; }],
      ["a saved pairing the PC never admitted", {}, async (run) => { run.devices.set(run.original.server_id, { ...run.original, device_id: null }); return {}; }],
      ["no account service", { accountService: null }, async () => ({})],
    ];
    it.each(local)("for %s sends nothing and writes nothing", async (_name, options, given) => {
      const run = await fixture(options);
      const enrollOptions = await given(run);
      const before = run.devices.get(run.original.server_id);
      expect(await run.enroll(true, enrollOptions)).toBe("local");
      expect(run.trace).toEqual(["settled"]);
      expect(run.devices.get(run.original.server_id)).toEqual(before!);
    });

    it("for a saved pairing of a PC waiting for an add at the PC drops what its row says of an account", async () => {
      const run = await fixture({ linked: false, addAtPc: true, planned: false });
      expect(await run.enroll(false)).toBe("local");
      expect(run.trace).toEqual([
        "pc opened /api/account/status",
        "write enrollment=-@- account=- key=account-key pending=-",
        "settled",
      ]);
    });

    it("for a PC that refuses the link is settled before its row is kept as its own", async () => {
      const run = await fixture({ pinned: true, planned: false, ownKey: true, linked: false });
      expect(await run.enroll(false)).toBe("local");
      expect(run.trace).toEqual([
        "pc opened /api/account/status",
        "svc GET /v1/pcs as first",
        "renew opened",
        "write enrollment=-@- account=- key=own-key pending=account-key",
        "pc opened /api/account/link",
        "settled",
        "write enrollment=-@- account=- key=own-key pending=-",
      ]);
      expect(run.devices.get(run.original.server_id)?.pending_key).toBeUndefined();
    });

    it("while this device leaves the account", async () => {
      const run = await fixture();
      const leaving = run.controller.leave();
      expect(await run.enroll(true)).toBe("local");
      expect(run.trace.filter((entry) => entry.startsWith("pc ") || entry.startsWith("open ") || entry === "settled")).toEqual(["settled"]);
      await leaving;
    });
  });

  describe("an enrollment that is stopped", () => {
    it("by a signal aborted before it starts throws its reason and sends nothing", async () => {
      const run = await fixture();
      const reason = new Error("cancelled before");
      await expect(run.enroll(true, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
      expect(run.trace).toEqual(["settled"]);
      expect(run.devices.get(run.original.server_id)).toEqual(run.original);
    });

    it("by its signal while the PC answers throws the signal's reason and records no failure", async () => {
      const run = await fixture({ held: "/api/account/status" });
      const cancel = new AbortController();
      const reason = new Error("cancelled at the PC");
      const pending = run.enroll(true, { signal: cancel.signal }).catch((error: unknown) => error);
      await run.reached.promise;
      cancel.abort(reason);
      run.held.resolve();
      expect(await pending).toBe(reason);
      expect(run.trace).toEqual([
        "write enrollment=pending@account account=account key=account-key pending=-",
        "svc GET /v1/pcs as first",
        "changed",
        "open own1",
        "pc own1 /api/account/status",
        "close own1",
        "settled",
      ]);
    });

    it("by a Forget (cancelEnrollment) while the PC answers: the pairing's generation moved, so nothing more is written", async () => {
      const run = await fixture({ held: "/api/account/status" });
      const pending = run.enroll(true).catch((error: unknown) => error);
      await run.reached.promise;
      run.controller.cancelEnrollment(run.original.server_id);
      run.held.resolve();
      expect(await pending).toMatchObject({ name: "AbortError", message: "The pairing was forgotten or replaced" });
      expect(run.trace).toEqual([
        "write enrollment=pending@account account=account key=account-key pending=-",
        "svc GET /v1/pcs as first",
        "changed",
        "open own1",
        "pc own1 /api/account/status",
        "close own1",
        "settled",
      ]);
    });

    it("by a pairing another tab replaced while the PC answers: the replacement is left as it is", async () => {
      const run = await fixture({ held: "/api/account/status" });
      const pending = run.enroll(false).catch((error: unknown) => error);
      await run.reached.promise;
      const replacement = { ...run.original, device_id: "56".repeat(8) };
      run.devices.set(run.original.server_id, replacement);
      run.held.resolve();
      expect(await pending).toMatchObject({ name: "AbortError", message: "The pairing was forgotten or replaced" });
      expect(run.trace).toEqual([
        "pc opened /api/account/status",
        "settled",
      ]);
      expect(run.devices.get(run.original.server_id)).toEqual(replacement);
    });

    it("by a Forget before it starts does not stop the next enrollment of that PC", async () => {
      const run = await fixture();
      run.controller.cancelEnrollment(run.original.server_id);
      expect(await run.enroll(false)).toEqual({ state: "complete", admitted: 2 });
    });
  });

  it("an enrollment the PC refuses records the failure, reads the rows again and throws", async () => {
    const run = await fixture({ enrollFails: true });
    const error = await run.enroll(false).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AccountPcError);
    expect(error).toMatchObject({ status: 503, code: "account_unavailable" });
    expect(run.trace).toEqual([
        "pc opened /api/account/status",
        "svc PUT /v1/pcs/<pc> as first",
        "settled",
        "svc GET /v1/pcs as first",
        "pc opened /api/account/status",
        "pc opened /api/account/enroll",
        "write enrollment=failed@account account=account key=account-key pending=-",
        "svc GET /v1/pcs as first",
        "changed",
      ]);
  });

  describe("a marked pairing whose admission named a key the account no longer has", () => {
    const prepared = async (run: Run): Promise<void> => {
      run.devices.delete(run.original.server_id);
      await run.controller.prepare(run.marked(), new AbortController().signal);
      run.devices.set(run.original.server_id, run.original);
      run.replaceKey(run.other);
      run.trace.length = 0;
    };

    it("posts the admission again with the key it links with, before the link", async () => {
      const run = await fixture({ linked: false });
      await prepared(run);
      expect(await run.enroll(true)).toEqual({ state: "complete", admitted: 2 });
      expect(run.trace).toEqual([
        "write enrollment=pending@account account=account key=account-key pending=-",
        "svc GET /v1/pcs as first",
        "changed",
        "open own1",
        "pc own1 /api/account/status",
        "svc POST /v1/admissions as first key=other-key",
        "svc GET /v1/pcs as first",
        "renew opened",
        "write enrollment=pending@account account=account key=account-key pending=other-key",
        "pc own1 /api/account/link",
        "write enrollment=pending@account account=account key=other-key pending=-",
        "svc PUT /v1/pcs/<pc> as first",
        "renew opened",
        "devices-changed",
        "settled",
        "open own2",
        "svc GET /v1/pcs as first",
        "pc own2 /api/account/status",
        "pc own2 /api/account/enroll",
        "close own2",
        "write enrollment=complete@account account=account key=other-key pending=-",
        "svc GET /v1/pcs as first",
        "changed",
        "close own1",
      ]);
    });

    it("sends no link when the admission of the new key is refused", async () => {
      const run = await fixture({ linked: false, admissionAnswer: (sent) => sent === 1 ? undefined : Response.json({ error: { code: "forbidden" } }, { status: 403 }) });
      await prepared(run);
      const error = await run.enroll(true).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AdmissionRefusedError);
      expect(run.trace).toEqual([
        "write enrollment=pending@account account=account key=account-key pending=-",
        "svc GET /v1/pcs as first",
        "changed",
        "open own1",
        "pc own1 /api/account/status",
        "svc POST /v1/admissions as first key=other-key",
        "write enrollment=failed@account account=account key=account-key pending=-",
        "svc GET /v1/pcs as first",
        "changed",
        "close own1",
      ]);
    });

    it("sends no admission again once the account key is the one the admission named", async () => {
      const run = await fixture({ linked: false });
      await prepared(run);
      run.replaceKey(run.key);
      expect(await run.enroll(true)).toEqual({ state: "complete", admitted: 2 });
      expect(run.trace.filter((entry) => entry.startsWith("svc POST /v1/admissions"))).toEqual([]);
    });
  });
});
