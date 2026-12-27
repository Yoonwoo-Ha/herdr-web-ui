import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { exportPublicKey, generateKeyPair, importPublicKey } from "../../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { knownPcs } from "../account/knownPcs.ts";
import { newRecordId, signAccountRecord } from "../../../../../packages/crypto/account-records.ts";
import { memoryAccountStore, newKey, type AccountSession, type AccountStore } from "../../../../../packages/account/store.ts";
import { createAccountController } from "./accountController.ts";
import type { RelayDevice, ShellDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";
import type { AccountView } from "../../../../../next/bridge/lib/relay/shellState.ts";
import { createShellTestPage } from "./shell.fixture.ts";

/**
 * Pins what one read of the account (accountController's refresh) does, in the order it does it: every read of the stored
 * sign-in (`session`), of the sign-in key and the account key, of the pairings (`list`), every request to the account
 * service with the sign-in whose token it carries, every `view.changed` with the view it draws, and what it leaves behind:
 * the view, the directory, the open key, the sign-in shown and the PCs kept for the account (knownPcs).
 */
const SERVICE = "https://account.invalid";
const ENDED = "Your sign-in ended. Sign in again to see every PC of your account.";
const UNREACHABLE = "The account service could not be reached. The PCs this device is paired with still work.";
const ACCOUNTS: Record<string, string> = { first: "account", later: "other", fresh: "account" };
const said = (text: string | null): string => text === ENDED ? "ended" : text === UNREACHABLE ? "unreachable" : String(text);
const drawn = (view: AccountView | null): string => {
  if (view === null) return "none";
  if (view.kind === "signing-in") return "signing-in";
  if (view.kind === "signed-out") return `signed-out${view.error === null ? "" : ` error=${said(view.error)}`}`;
  const pcs = view.pcs === null ? "none" : view.pcs.map((pc) => `${pc.name}${pc.accountOpen ? "+open" : ""}`).join(",") || "empty";
  return `signed-in ${view.provider} pcs=${pcs}${view.known?.length ? ` known=${view.known.map((pc) => pc.name).join(",")}` : ""}${view.error === null ? "" : ` error=${said(view.error)}`}`;
};
const sessionOf = (name: string, provider: AccountSession["provider"] = "github"): AccountSession => ({
  service: SERVICE, account: ACCOUNTS[name]!, provider, access_token: `token-${name}`, refresh_token: name, expires_at: Date.now() + 3_600_000, sign_in_id: name,
});
const pcOf = (name: string) => {
  const identity = generateKeyPair();
  const server_public_key = exportPublicKey(identity.publicKey);
  const server_id = deriveServerId(identity.publicKey);
  const public_key = Array.from(importPublicKey(server_public_key), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { server_id, server_public_key, row: { server_id, label: name, added_at: "2026-11-24T00:00:00.000Z", last_seen_at: null, public_key, relay: "wss://relay.invalid" } };
};

describe("refresh, as the controller runs it", () => {
  let browser: ReturnType<typeof createShellTestPage>;
  const controllers: ReturnType<typeof createAccountController>[] = [];
  const savedFetch = globalThis.fetch;
  beforeEach(() => { browser = createShellTestPage(); browser.setVisibility("hidden"); });
  afterEach(() => {
    for (const controller of controllers.splice(0)) controller.dispose();
    Reflect.deleteProperty(globalThis, "Capacitor");
    globalThis.fetch = savedFetch;
    browser.dispose();
  });

  interface Options {
    /** the sign-in stored when the controller is made; none when undefined */
    readonly signedIn?: string;
    /** the account service the controller is built with; undefined is the test service */
    readonly accountService?: null;
    /** the service registers a sign-in's key (POST /v1/devices/challenge and /v1/devices answer) */
    readonly register?: true;
  }

  async function fixture(options: Options = {}) {
    const trace: string[] = [];
    const memory = memoryAccountStore();
    // reads of the stored sign-in left before it cannot be read (storage failing): undefined, never
    let readable: number | undefined;
    const addsWritten = Promise.withResolvers<void>();
    const posted: unknown[] = [];
    const accountStore: AccountStore = {
      ...memory,
      key: () => { trace.push("key"); return memory.key(); },
      get: ((name: Parameters<AccountStore["get"]>[0]) => {
        trace.push(`get ${name}`);
        if (name === "session" && readable !== undefined && readable < 0) return Promise.reject(new Error("Storage cannot be read"));
        return memory.get(name);
      }) as AccountStore["get"],
      update: ((name: Parameters<AccountStore["update"]>[0], change: Parameters<AccountStore["update"]>[1]) => {
        if (name === "session") {
          trace.push("session");
          if (readable !== undefined && readable-- <= 0) return Promise.reject(new Error("Storage cannot be read"));
        }
        const written = memory.update(name, change);
        if (name === "adds") void written.then(() => addsWritten.resolve());
        return written;
      }) as AccountStore["update"],
    };
    if (options.signedIn !== undefined) await memory.set("session", sessionOf(options.signedIn));
    const desk = pcOf("Desk");
    const laptop = pcOf("Laptop");
    const rows: Record<string, unknown[]> = { account: [desk.row], other: [laptop.row] };
    const own = await memoryAccountStore().key();
    const paired = pcOf("Paired");
    const pairedDevice: RelayDevice = { server_id: paired.server_id, server_public_key: paired.server_public_key, relay: "wss://relay.invalid", name: "Paired", device_id: "12".repeat(8), private_key: own.private_key, public_spki: own.public_spki, label: "Phone" };
    const devices = new Map<string, RelayDevice>([[pairedDevice.server_id, pairedDevice]]);
    let onList: (() => void) | undefined;
    const store: ShellDeviceStore = {
      get: async (id) => devices.get(id),
      list: async () => {
        trace.push("list");
        const listed = [...devices.values()];
        const step = onList;
        onList = undefined;
        step?.();
        return listed;
      },
      remove: async () => { throw new TypeError("No pairing is removed here"); },
      removeRow: async () => { throw new TypeError("No pairing is removed here"); },
      update: async () => { throw new TypeError("No pairing is written here"); },
    };
    let pcsAnswer: "rows" | "503" = "rows";
    let held: { readonly reached: ReturnType<typeof Promise.withResolvers<void>>; readonly gate: ReturnType<typeof Promise.withResolvers<void>> } | undefined;
    const accountFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      const route = `${request.method} ${new URL(request.url).pathname}`;
      const name = (request.headers.get("authorization") ?? "").replace("Bearer token-", "");
      trace.push(`svc ${route} as ${name}`);
      if (route === "GET /v1/pcs") {
        const hold = held;
        held = undefined;
        if (hold !== undefined) { hold.reached.resolve(); await hold.gate.promise; }
        return pcsAnswer === "503" ? Response.json({ error: { code: "unavailable", message: "Down" } }, { status: 503 }) : Response.json({ pcs: rows[ACCOUNTS[name] ?? ""] ?? [] });
      }
      if (route === "POST /v1/devices/challenge") {
        return options.register ? Response.json({ challenge_id: "12".repeat(16), challenge: "register-this-sign-in" }) : Response.json({ error: { code: "refused", message: "No" } }, { status: 400 });
      }
      if (route === "POST /v1/records") { posted.push(await request.json()); return Response.json({ queued: 1 }); }
      if (route === "POST /v1/devices" && options.register) return Response.json({ no: 7, key: (await request.json() as { key: string }).key });
      return Response.json({ error: { code: "not_found", message: "No such route" } }, { status: 404 });
    };
    let active = true;
    const waiters: { readonly holds: (view: AccountView | null) => boolean; readonly resolve: () => void }[] = [];
    const controller = createAccountController({
      container: Object.create(null), entryUrl: "https://app.ovis.invalid", renderApp: () => { throw new TypeError("No app here"); },
      store, accountStore, accountService: options.accountService === null ? null : SERVICE, accountProviders: ["github", "apple"], accountFetch, label: "Phone",
    }, {
      active: () => active,
      changed: async () => {
        trace.push(`changed ${drawn(controller.state)}`);
        for (const waiter of waiters.splice(0)) if (waiter.holds(controller.state)) waiter.resolve(); else waiters.push(waiter);
      },
      outdated: () => new Set(),
    });
    controllers.push(controller);
    return {
      controller, trace, memory, devices, desk, laptop, paired: pairedDevice, posted,
      /** the kept adds were written back after a send */
      addsWritten: addsWritten.promise,
      first: sessionOf("first"), later: sessionOf("later", "google"),
      setActive: (next: boolean) => { active = next; },
      answerPcs: (next: "rows" | "503") => { pcsAnswer = next; },
      /** the next GET /v1/pcs waits until released */
      hold: () => { const hold = { reached: Promise.withResolvers<void>(), gate: Promise.withResolvers<void>() }; held = hold; return { reached: hold.reached.promise, release: () => hold.gate.resolve() }; },
      /** runs `step` inside the next pairings read, after its rows were taken */
      onNextList: (step: () => void) => { onList = step; },
      /** the stored sign-in reads `allowed` more times, then cannot be read */
      breakSessionAfter: (allowed: number) => { readable = allowed; },
      /** the view drawn once `holds` */
      drawnWhen: (holds: (view: AccountView | null) => boolean) => new Promise<void>((resolve) => { if (holds(controller.state)) resolve(); else waiters.push({ holds, resolve }); }),
      /** what calling `start` did before it first waited */
      syncTrace: (start: () => Promise<unknown>) => { const mark = trace.length; const run = start(); return { said: trace.slice(mark), run }; },
    };
  }
  type Run = Awaited<ReturnType<typeof fixture>>;
  /** signed in as `first`, its directory read once (an initial read), the trace emptied */
  const signedIn = async (options: Options = {}): Promise<Run> => {
    const run = await fixture({ signedIn: "first", ...options });
    await run.controller.refresh(true);
    expect(drawn(run.controller.state)).toBe("signed-in github pcs=Paired,Desk");
    run.trace.length = 0;
    return run;
  };
  const LATER_READ = ["session", "svc GET /v1/pcs as first", "get signin_key", "list", "key", "session", "get adds", "changed signed-in github pcs=Paired,Desk"];

  describe("an initial read", () => {
    it("names the sign-in before it is read, then reads the directory, the keys, the pairings and the sign-in again, in order", async () => {
      const run = await fixture({ signedIn: "first" });
      await run.controller.refresh(true);
      expect(run.trace).toEqual([
        "session",
        "changed signed-in github pcs=none",
        "svc GET /v1/pcs as first",
        "get signin_key",
        "list",
        "key",
        "session",
        "get adds",
        "changed signed-in github pcs=Paired,Desk",
      ]);
      expect(run.controller.directory.map((pc) => pc.server_id)).toEqual([run.desk.server_id]);
      expect(run.controller.signedInAs?.sign_in_id).toBe("first");
      expect(run.controller.openKey).toBeNull();
      expect(knownPcs("account")).toEqual([{ server_id: run.desk.server_id, name: "Desk" }]);
    });

    it("with no sign-in stored draws the signed-out page once and reads nothing more", async () => {
      const run = await fixture();
      await run.controller.refresh(true);
      expect(run.trace).toEqual(["session", "changed signed-out"]);
      expect(run.controller.state).toEqual({ kind: "signed-out", error: null });
    });

    it("whose directory read fails draws the pairings alone, saying the service could not be reached", async () => {
      const run = await fixture({ signedIn: "first" });
      run.answerPcs("503");
      await run.controller.refresh(true);
      expect(run.trace).toEqual([
        "session", "changed signed-in github pcs=none", "svc GET /v1/pcs as first", "list", "session", "changed signed-in github pcs=Paired error=unreachable",
      ]);
      expect(run.controller.directory).toEqual([]);
      expect(knownPcs("account")).toEqual([]);
    });

    it("with no account service does nothing", async () => {
      const run = await fixture({ signedIn: "first", accountService: null });
      await run.controller.refresh(true);
      await run.controller.refresh(false, true);
      expect(run.trace).toEqual([]);
      expect(run.controller.state).toBeNull();
    });
  });

  describe("the adds kept for the account", () => {
    it("are sent for the sign-in's account once its directory is read, and what was sent is dropped", async () => {
      const run = await fixture({ signedIn: "first" });
      const signer = await run.memory.key();
      const peer = await newKey();
      const record = await signAccountRecord({ v: 1, kind: "add", account: "account", key: peer.public_spki, label: "Other device", role: "drive", issued_at: new Date().toISOString(), id: newRecordId(), signer: signer.public_spki }, signer.private_key);
      await run.memory.set("adds", { [record.id]: { account: "account", record, to: [run.desk.server_id] } });
      await run.controller.refresh(true);
      await run.addsWritten;
      expect(run.trace.filter((line) => line.startsWith("svc"))).toEqual(["svc GET /v1/pcs as first", "svc POST /v1/records as first"]);
      expect(run.posted).toEqual([{ server_ids: [run.desk.server_id], record }]);
      expect(await run.memory.get("adds")).toBeUndefined();
    });
  });

  describe("a later read", () => {
    it("draws nothing before the directory answers, then draws it once", async () => {
      const run = await signedIn();
      await run.controller.refresh();
      expect(run.trace).toEqual(LATER_READ);
    });

    it("does nothing while the page is not the front page, unless forced", async () => {
      const run = await signedIn();
      run.setActive(false);
      const quiet = run.syncTrace(() => run.controller.refresh());
      await quiet.run;
      expect([quiet.said, run.trace]).toEqual([[], []]);
      await run.controller.refresh(false, true);
      expect(run.trace).toEqual(LATER_READ);
    });

    it("does nothing on the signed-out page unless forced, and a forced one finds the sign-in ended", async () => {
      const run = await fixture();
      await run.controller.refresh();
      expect(run.trace).toEqual([]);
      await run.controller.refresh(false, true);
      expect(run.trace).toEqual(["session", "session", "changed signed-out error=ended"]);
    });

    it("whose directory read fails keeps the rows it drew, with the PCs kept for the account", async () => {
      const run = await signedIn();
      run.answerPcs("503");
      await run.controller.refresh();
      expect(run.trace).toEqual(["session", "svc GET /v1/pcs as first", "list", "session", "changed signed-in github pcs=Paired,Desk known=Desk error=unreachable"]);
      expect(run.controller.directory.map((pc) => pc.server_id)).toEqual([run.desk.server_id]);
      expect(knownPcs("account")).toEqual([{ server_id: run.desk.server_id, name: "Desk" }]);
    });
  });

  describe("a sign-in that changes", () => {
    it("draws another tab's sign-in's heading alone before reading its directory", async () => {
      const run = await signedIn();
      await run.memory.set("session", run.later);
      await run.controller.refresh(false, true);
      expect(run.trace).toEqual([
        "session", "changed signed-in google pcs=none", "svc GET /v1/pcs as later", "get signin_key", "list", "key", "session", "get adds", "changed signed-in google pcs=Paired,Laptop",
      ]);
      expect(run.controller.signedInAs?.sign_in_id).toBe("later");
      expect(run.controller.directory.map((pc) => pc.server_id)).toEqual([run.laptop.server_id]);
      expect([knownPcs("account"), knownPcs("other")]).toEqual([[], [{ server_id: run.laptop.server_id, name: "Laptop" }]]);
    });

    it("stored while the directory was out: the service refuses the old one's read, the new sign-in's heading is drawn, and its directory is read", async () => {
      const run = await signedIn();
      const held = run.hold();
      const reading = run.controller.refresh();
      await held.reached;
      await run.memory.set("session", run.later);
      held.release();
      await reading;
      expect(run.trace).toEqual([
        "session", "svc GET /v1/pcs as first", "session",
        "changed signed-in google pcs=none",
        "session", "svc GET /v1/pcs as later", "get signin_key", "list", "key", "session", "get adds", "changed signed-in google pcs=Paired,Laptop",
      ]);
      expect(run.controller.directory.map((pc) => pc.server_id)).toEqual([run.laptop.server_id]);
    });

    it("stored after the directory answered: the answer is not drawn, the new sign-in's heading is, and its directory is read", async () => {
      const run = await signedIn();
      run.onNextList(() => { void run.memory.set("session", run.later); });
      await run.controller.refresh();
      expect(run.trace).toEqual([
        "session", "svc GET /v1/pcs as first", "get signin_key", "list", "key", "session",
        "changed signed-in google pcs=none",
        "session", "svc GET /v1/pcs as later", "get signin_key", "list", "key", "session", "get adds", "changed signed-in google pcs=Paired,Laptop",
      ]);
      expect(run.controller.directory.map((pc) => pc.server_id)).toEqual([run.laptop.server_id]);
    });

    it("ended while the directory was out: the signed-out page, saying so, with nothing kept", async () => {
      const run = await signedIn();
      const held = run.hold();
      const reading = run.controller.refresh();
      await held.reached;
      await run.memory.set("session", undefined);
      held.release();
      await reading;
      expect(run.trace).toEqual(["session", "svc GET /v1/pcs as first", "session", "changed signed-out error=ended"]);
      expect(run.controller.directory).toEqual([]);
      expect(run.controller.signedInAs).toBeUndefined();
      expect(knownPcs("account")).toEqual([]);
    });

    it("ended after the directory answered: the signed-out page, saying so, with nothing kept", async () => {
      const run = await signedIn();
      run.onNextList(() => { void run.memory.set("session", undefined); });
      await run.controller.refresh();
      expect(run.trace).toEqual(["session", "svc GET /v1/pcs as first", "get signin_key", "list", "key", "session", "session", "changed signed-out error=ended"]);
      expect(run.controller.directory).toEqual([]);
      expect(run.controller.signedInAs).toBeUndefined();
      expect(knownPcs("account")).toEqual([]);
    });

    it("that cannot be told ended, the stored sign-in unreadable: the rows stay, saying the service could not be reached", async () => {
      const run = await signedIn();
      const held = run.hold();
      const reading = run.controller.refresh();
      await held.reached;
      await run.memory.set("session", undefined);
      run.breakSessionAfter(0);
      held.release();
      await reading;
      expect(run.trace).toEqual(["session", "svc GET /v1/pcs as first", "session", "get session", "changed signed-in github pcs=Paired,Desk error=unreachable"]);
      expect(knownPcs("account")).toEqual([{ server_id: run.desk.server_id, name: "Desk" }]);
    });

    it("gone after the directory answered and then unreadable: the rows stay, saying the service could not be reached", async () => {
      const run = await signedIn();
      run.onNextList(() => { void run.memory.set("session", undefined); run.breakSessionAfter(1); });
      await run.controller.refresh();
      expect(run.trace).toEqual(["session", "svc GET /v1/pcs as first", "get signin_key", "list", "key", "session", "session", "get session", "changed signed-in github pcs=Paired,Desk error=unreachable"]);
      expect(run.controller.directory.map((pc) => pc.server_id)).toEqual([run.desk.server_id]);
    });

    it("stored while a failed read is handled: the failure is not drawn under the old sign-in, and the new one is read", async () => {
      const run = await signedIn();
      run.answerPcs("503");
      run.onNextList(() => { void run.memory.set("session", run.later); });
      await run.controller.refresh();
      expect(run.trace.filter((line) => line.startsWith("svc") || line.startsWith("changed"))).toEqual([
        "svc GET /v1/pcs as first", "changed signed-in google pcs=none", "svc GET /v1/pcs as later", "changed signed-in google pcs=Paired error=unreachable",
      ]);
      expect(run.controller.signedInAs?.sign_in_id).toBe("later");
    });

    it("signed out while the directory was out: the answer is dropped and nothing of it is kept", async () => {
      const run = await signedIn();
      const held = run.hold();
      const reading = run.controller.refresh();
      await held.reached;
      run.controller.signOut();
      const mark = run.trace.length;
      held.release();
      await reading;
      expect(run.trace.slice(mark).filter((line) => line.startsWith("changed") || line === "get adds")).toEqual([]);
      expect(run.controller.state).toEqual({ kind: "signed-out", error: null });
      expect(run.controller.directory).toEqual([]);
      expect(knownPcs("account")).toEqual([]);
    });
  });

  describe("pairings that change during a read", () => {
    it("are read again before the rows are drawn", async () => {
      const run = await signedIn();
      run.onNextList(() => { run.controller.cancelEnrollment(run.paired.server_id); run.devices.delete(run.paired.server_id); });
      await run.controller.refresh();
      expect(run.trace).toEqual(["session", "svc GET /v1/pcs as first", "get signin_key", "list", "key", "session", "list", "session", "get adds", "changed signed-in github pcs=Desk"]);
    });

    it("are read again before a failed read's rows are drawn", async () => {
      const run = await signedIn();
      run.answerPcs("503");
      run.onNextList(() => { run.controller.cancelEnrollment(run.paired.server_id); run.devices.delete(run.paired.server_id); });
      await run.controller.refresh();
      expect(run.trace).toEqual(["session", "svc GET /v1/pcs as first", "list", "session", "list", "session", "changed signed-in github pcs=Desk known=Desk error=unreachable"]);
    });
  });

  describe("reads that overlap", () => {
    it("a read while one is out does nothing, forced or not; refreshNow waits for it and reads again", async () => {
      const run = await signedIn();
      const held = run.hold();
      const reading = run.controller.refresh();
      await held.reached;
      const again = run.syncTrace(() => run.controller.refresh());
      await again.run;
      const forced = run.syncTrace(() => run.controller.refresh(false, true));
      await forced.run;
      expect([again.said, forced.said, run.trace]).toEqual([[], [], ["session", "svc GET /v1/pcs as first"]]);
      const now = run.controller.refreshNow();
      held.release();
      await reading;
      await now;
      expect(run.trace.filter((line) => line.startsWith("svc"))).toEqual(["svc GET /v1/pcs as first", "svc GET /v1/pcs as first"]);
      expect(drawn(run.controller.state)).toBe("signed-in github pcs=Paired,Desk");
    });

    it("a delete under way holds a later read back, not a forced one", async () => {
      const run = await signedIn();
      const deleting = run.controller.deleteAccount();
      const later = run.syncTrace(() => run.controller.refresh());
      const forced = run.syncTrace(() => run.controller.refresh(false, true));
      expect([later.said, forced.said]).toEqual([[], ["session"]]);
      await Promise.all([later.run, forced.run, deleting]);
    });

    it("a leave under way holds every read back, initial and forced too", async () => {
      const run = await signedIn();
      const leaving = run.controller.leave();
      const initial = run.syncTrace(() => run.controller.refresh(true));
      const forced = run.syncTrace(() => run.controller.refresh(false, true));
      expect([initial.said, forced.said]).toEqual([[], []]);
      await Promise.all([initial.run, forced.run, leaving]);
    });
  });

  describe("the sign-in's own key", () => {
    const keptFor = async (run: Run, session: AccountSession, no: number | null) => {
      await run.memory.set("signin_key", { account: session.account, sign_in_id: session.sign_in_id!, key: await newKey(), no });
    };

    it("registered already: opens the account's PCs with it, and nothing is registered", async () => {
      const run = await fixture({ signedIn: "first" });
      await keptFor(run, run.first, 3);
      await run.controller.refresh(true);
      expect(run.trace).toEqual(["session", "changed signed-in github pcs=none", "svc GET /v1/pcs as first", "get signin_key", "list", "key", "session", "get adds", "changed signed-in github pcs=Paired,Desk+open"]);
      expect(run.controller.openKey?.no).toBe(3);
    });

    it("kept unregistered: registered before the rows are drawn, which then open with it", async () => {
      const run = await fixture({ signedIn: "first", register: true });
      await keptFor(run, run.first, null);
      await run.controller.refresh(true);
      expect(run.trace).toEqual([
        "session", "changed signed-in github pcs=none", "svc GET /v1/pcs as first", "get signin_key",
        "session", "get signin_key", "svc POST /v1/devices/challenge as first", "svc POST /v1/devices as first",
        "list", "key", "session", "get adds", "changed signed-in github pcs=Paired,Desk+open",
      ]);
      expect(run.controller.openKey?.no).toBe(7);
    });

    it("kept unregistered: not registered when the caller says skip, or just tried for this sign-in; registered when it tried another's", async () => {
      const run = await fixture({ signedIn: "first" });
      await keptFor(run, run.first, null);
      const plain = ["session", "changed signed-in github pcs=none", "svc GET /v1/pcs as first", "get signin_key", "list", "key", "session", "get adds", "changed signed-in github pcs=Paired,Desk"];
      await run.controller.refresh(true, false, "skip");
      expect(run.trace.splice(0)).toEqual(plain);
      await run.controller.refresh(true, false, run.first);
      expect(run.trace.splice(0)).toEqual(plain);
      await run.controller.refresh(true, false, run.later);
      expect(run.trace.filter((line) => line.startsWith("svc"))).toEqual(["svc GET /v1/pcs as first", "svc POST /v1/devices/challenge as first"]);
      expect(run.controller.openKey).toBeNull();
    });

    it("a skip carries into the read of a sign-in that took the read's place; a sign-in just tried does not, even when it is the new one", async () => {
      for (const tried of ["skip", "later"] as const) {
        const run = await signedIn();
        await keptFor(run, run.later, null);
        const held = run.hold();
        const reading = run.controller.refresh(false, true, tried === "skip" ? "skip" : run.later);
        await held.reached;
        await run.memory.set("session", run.later);
        held.release();
        await reading;
        expect([tried, run.trace.filter((line) => line.startsWith("svc"))]).toEqual([tried, [
          "svc GET /v1/pcs as first", "svc GET /v1/pcs as later", ...(tried === "skip" ? [] : ["svc POST /v1/devices/challenge as later"]),
        ]]);
      }
    });

    it("a sign-in's registration that failed is tried again by later reads, three times at most", async () => {
      const run = await fixture();
      await run.controller.refresh(true);
      Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: { isNativePlatform: () => true, getPlatform: () => "ios", PluginHeaders: [{ name: "OvisAuth" }], nativePromise: async () => ({ idToken: "apple-id-token" }) } });
      globalThis.fetch = Object.assign(async () => Response.json({ access_token: "token-fresh", refresh_token: "fresh", expires_in: 3600, account: "account", provider: "apple" }), { preconnect: savedFetch.preconnect });
      const listed = run.drawnWhen((view) => view?.kind === "signed-in" && view.pcs !== null);
      run.controller.signIn("apple");
      await listed;
      const tries = (): number => run.trace.filter((line) => line === "svc POST /v1/devices/challenge as fresh").length;
      expect(tries()).toBe(1);
      // the sign-in's own read may still be finishing: refreshNow waits it out, then reads once
      await run.controller.refreshNow();
      for (let round = 0; round < 4; round += 1) await run.controller.refresh();
      expect(tries()).toBe(4);
      expect(drawn(run.controller.state)).toBe("signed-in apple pcs=Paired,Desk");
    });
  });
});
