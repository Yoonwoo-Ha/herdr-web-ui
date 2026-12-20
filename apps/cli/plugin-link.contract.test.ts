/**
 * `ovis login` / `ovis add` against this PC's own server (apps/host/index.ts on a state folder of its own and a free
 * port): a device of the account that signed in presses Add, and this PC takes that admission from the command
 * (`POST /api/account/one-press`) on its own proof to the account service, after reading its relay identity from
 * `GET /api/relay`. The relay of that harness never comes online, so the command alone is told its phase is
 * connecting/online while keeping every identity field (`server_id`, `public_key`, `relay`, `name`) from the real
 * server response.
 */
import { afterEach, expect, test } from "bun:test";
import { pairingPc, type Pc } from "../host/account/pairing.test-helpers.ts";
import { bounded } from "../host/relay/test-helpers.ts";
import { link } from "./plugin-link.ts";

const pcs: Pc[] = [];
afterEach(async () => {
  for (const pc of pcs.splice(0)) await pc.close();
});

const OWNER = "acct_owner";

/** Lines typed at a terminal when the test types them: one typed while nothing reads waits for the next read. */
function terminalLines() {
  const kept: string[] = [];
  let reader: ((line: IteratorResult<string>) => void) | null = null;
  return {
    lines: { next: () => { const line = kept.shift(); return line !== undefined ? Promise.resolve({ value: line, done: false as const }) : new Promise<IteratorResult<string>>((resolve) => { reader = resolve; }); } },
    type: (line: string) => { const resolve = reader; reader = null; if (resolve === null) kept.push(line); else resolve({ value: line, done: false }); },
    discard: () => { kept.length = 0; return true; },
  };
}

test("ovis add --account, as a script or an agent runs it with no terminal: this PC reads its relay identity from GET /api/relay and takes the one-press admission on its own proof", async () => {
  const made = await pairingPc();
  pcs.push(made);
  const service = made.account;
  service.opensAll = true;
  const origin = `http://127.0.0.1:${made.app.port}`;
  const out: string[] = [];
  const asked: number[] = [];
  let signedIn = false;
  let pressed: Promise<Response> | null = null;
  const serverId = made.app.context.services.relay.currentIdentity()!.server_id;
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    const response = await globalThis.fetch(request);
    if (path === "/api/relay" && request.method === "GET" && response.ok) {
      const body = await response.json() as Record<string, unknown>;
      return Response.json({ ...body, phase: made.devices.account() === null ? "connecting" : "online", blocked: null });
    }
    if (path === "/api/account/one-press") asked.push(response.status);
    return response;
  };
  const code = await bounded(link(["--account", OWNER], {
    origin, headers: {}, fetch, accountService: "https://account.test", serviceFetch: service.fetch, signal: new AbortController().signal,
    lines: { next: () => new Promise(() => {}) }, terminal: false, isTty: false,
    // the waits between asks end at once, until the device pressed Add
    wait: (_ms, signal) => new Promise((resolve, reject) => { if (signal.aborted) reject(signal.reason); else setTimeout(resolve, 0); }),
    out: (text) => {
      out.push(text);
      const shown = /code:? ([A-Z0-9-]{4,16})\b/.exec(text);
      if (shown && !signedIn) { signedIn = true; service.approveDevice(shown[1]!, OWNER); }
      // a device of the account, with a sign-in of its own made just now, presses Add on this PC's card
      if (text.includes("press Add for")) {
        pressed = service.fetch(new Request(`https://account.test/v1/pcs/${serverId}/admit`, {
          method: "POST", headers: { authorization: `Bearer ${service.issueToken(OWNER)}`, "content-type": "application/json" }, body: "{}",
        }));
      }
    },
  }));
  expect((await pressed!)?.status).toBe(200);
  expect(code).toBe(0);
  expect(out.join("")).toContain(`Ovis account ${OWNER.slice(0, 12)} (signed in with GitHub) is the one --account names.`);
  expect(out.join("")).not.toContain("\x1b");
  expect(out.join("")).toContain("Added. Open ");
  expect(out.join("")).not.toContain("approve");
  // the first ask, with no account, only asked whether this PC takes such an add; every ask after it but the last found no admission yet
  expect(asked[0]).toBe(400);
  expect(asked.slice(1, -1).every((status) => status === 404)).toBe(true);
  expect(asked.at(-1)).toBe(200);
  expect(made.devices.account()).toBe(OWNER);
  expect(service.pcs(OWNER).map((entry) => [entry.server_id, entry.listed_by_device])).toEqual([[serverId, false]]);
});

test("ovis login at a terminal confirms the account with yes and completes one-press admission without waiting for SAS joins", async () => {
  const made = await pairingPc();
  pcs.push(made);
  const service = made.account;
  service.opensAll = true;
  const origin = `http://127.0.0.1:${made.app.port}`;
  const serverId = made.app.context.services.relay.currentIdentity()!.server_id;
  const keys = terminalLines();
  const out: string[] = [];
  let signedIn = false;
  let skew = 0;
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const response = await globalThis.fetch(request);
    if (new URL(request.url).pathname === "/api/relay" && request.method === "GET" && response.ok) {
      const body = await response.json() as Record<string, unknown>;
      return Response.json({ ...body, phase: made.devices.account() === null ? "connecting" : "online", blocked: null });
    }
    return response;
  };
  const code = await bounded(link([], {
    origin, headers: {}, fetch, accountService: "https://account.test", serviceFetch: service.fetch, signal: new AbortController().signal,
    lines: keys.lines, discard: keys.discard, terminal: true, isTty: true, now: () => Date.now() + skew,
    wait: (_ms, signal) => new Promise((resolve, reject) => { if (signal.aborted) reject(signal.reason); else setTimeout(resolve, 0); }),
    out: (text) => {
      out.push(text);
      const shown = /code:? ([A-Z0-9-]{4,16})\b/.exec(text);
      if (shown && !signedIn) { signedIn = true; service.approveDevice(shown[1]!, OWNER); }
      if (text.includes("Is this your account? Type yes")) {
        skew += 2_000;
        keys.type("yes");
      }
      if (text.includes("press Add for")) {
        void service.fetch(new Request(`https://account.test/v1/pcs/${serverId}/admit`, {
          method: "POST", headers: { authorization: `Bearer ${service.issueToken(OWNER)}`, "content-type": "application/json" }, body: "{}",
        }));
      }
    },
  }));
  expect(code).toBe(0);
  expect(made.devices.account()).toBe(OWNER);
  expect(out.join("")).toContain("Added. Open ");
  expect(out.join("")).toContain("from My PCs.");
  expect(out.join("")).not.toContain("approve");
});
