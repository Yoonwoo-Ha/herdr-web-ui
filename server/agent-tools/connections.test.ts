import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAP_CONTRACT, LEGACY_CONTRACT } from "../../shared/harness-tool.ts";
import { lineCall } from "../line-call.ts";
import { HubConnections } from "./connections.ts";

let dir: string, server: Server, connections: HubConnections;
afterEach(() => { connections.close(); server.close(); rmSync(dir, { recursive: true, force: true }); });

it("refuses a call past the active limit in the envelope the caller sent", async () => {
  dir = mkdtempSync(join(tmpdir(), "fap-conn-"));
  const socket = join(dir, "hub.sock");
  connections = new HubConnections();
  let held = 0;
  const all = Promise.withResolvers<void>();
  // every call is held until the test ends, so the 33rd finds 32 active
  server = createServer(s => connections.receive(s, () => { if (++held === 32) all.resolve(); return new Promise<object>(() => {}); }));
  await new Promise<void>(ready => server.listen(socket, ready));
  const call = (contract: string) => lineCall(socket, { id: 1, contract, token: "t", verb: "scope", args: {} }, 2000);
  const pending = Array.from({ length: 32 }, () => call(FAP_CONTRACT).catch(() => null));
  await all.promise;
  expect(await call(LEGACY_CONTRACT)).toEqual({ contract: LEGACY_CONTRACT, kind: "refusal", error: { code: "rate_limited", message: "Too many active calls." } });
  expect(await call(FAP_CONTRACT)).toMatchObject({ contract: FAP_CONTRACT, error: { code: "rate_limited" } });
  connections.close();
  await Promise.all(pending);
});
