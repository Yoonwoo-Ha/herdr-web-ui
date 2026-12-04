import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportAccountKey, newRecordId, signSafetyRecord } from "../../shared/account-records.ts";
import type { ServerMessage } from "../../shared/protocol.ts";
import { DeviceJournal } from "../account/device-journal.ts";
import { PcAccountState } from "../account/pc-binding.ts";
import { RemovalEvidence } from "../account/removal-evidence.ts";
import { SafetyLog } from "../account/safety-log.ts";
import { DeviceStore } from "../devices.ts";
import { caughtUp, relayConnection, relayFixture } from "../relay/test-helpers.ts";
import { connectionData, type Client } from "./connections.ts";
import { createSocket } from "./socket.ts";

const ACCOUNT = "acct_1";
const dirs: string[] = [];
const fixtures: ReturnType<typeof relayFixture>[] = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Key { keys: CryptoKeyPair; spki: string }

function pc() {
  const dir = mkdtempSync(join(tmpdir(), "ovis-notice-answer-"));
  dirs.push(dir);
  const log = SafetyLog.open(dir);
  const devices = new DeviceStore(dir, null, null, { safety: log, pc: PcAccountState.open(dir), removals: RemovalEvidence.open(dir, log), journal: DeviceJournal.open(dir, () => log.ensureFile()) });
  return { dir, devices };
}

async function member(devices: DeviceStore): Promise<Key & { id: string }> {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const spki = await exportAccountKey(keys.publicKey);
  const id = devices.pairRelay(devices.startPairing().code, "Phone", spki)!.device.id;
  devices.linkAccountKey(id, spki, spki, ACCOUNT);
  return { keys, spki, id };
}

const block = (target: string, by: Key) =>
  signSafetyRecord({ v: 1, kind: "block", account: ACCOUNT, target, target_no: 9, signer_no: 1, signer: by.spki, signed_at: new Date().toISOString(), nonce: newRecordId() }, by.keys.privateKey);

function noticeSocket(devices: DeviceStore, deviceId: string) {
  const handler = createSocket({
    clients: new Set(), present: new Set(), stopped: () => false, admit: () => true, setRole() {},
    watchable: () => false, terminalHistory: () => false, terminalModes: () => false, watchPane() {}, unwatchPane() {},
    end() {}, holdPending() {}, attachments: new Map(), clientSnapshot: async () => { throw new Error("Snapshot not used"); },
    herdrLifetime: () => undefined, browserSnapshot: (snapshot) => snapshot, countVisit() {}, drainOutput() {}, frames: {} as never,
    accountEnabled: true,
    notices: { replay: (id) => devices.noticeReplay(id), seen: (id, seq) => devices.noticeSeen(id, seq), itsMe: () => false },
  });
  const replies: ServerMessage[] = [];
  const client: Client = {
    data: connectionData({ deviceId, readOnly: false }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0,
    send: (raw) => { replies.push(JSON.parse(String(raw))); return 1; }, close() {},
  };
  return { send: (frame: unknown) => handler.message(client, JSON.stringify(frame)), replies };
}

describe("blocks and freezes on the PC (P16, P21, T51)", () => {
  test("T51: a non-string notice ID neither applies blocks nor sends a result", async () => {
    const { devices } = pc();
    const signer = await member(devices);
    const target = await member(devices);
    const record = await block(target.spki, signer);
    const socket = noticeSocket(devices, signer.id);

    await socket.send({ type: "notice-answer", id: 51, answer: "not_me", blocks: [record] });

    expect(socket.replies).toEqual([]);
    expect(devices.has(target.id)).toBe(true);
  });

  test("T51: an empty legacy Not me receives an empty receipt list", async () => {
    const fixture = relayFixture(false, { accountOpensAll: false });
    fixtures.push(fixture);
    const socket = new WebSocket(`ws://127.0.0.1:${fixture.app.port}/ws`);
    try {
      const replies = await new Promise<string[]>((resolve, reject) => {
        const received: string[] = [];
        let sent = false;
        socket.onerror = () => reject(new Error("Could not open the events socket"));
        socket.onclose = () => reject(new Error("Events socket closed before the sentinel"));
        socket.onmessage = (event) => {
          const raw = String(event.data);
          const frame: { type: string; id?: number } = JSON.parse(raw);
          if (!sent) {
            if (frame.type !== "snapshot" && frame.type !== "error") return;
            sent = true;
            socket.send(JSON.stringify({ type: "notice-answer", id: "gate", answer: "not_me", blocks: [] }));
            socket.send(JSON.stringify({ type: "ping", id: 51 }));
          } else if (frame.type === "pong" && frame.id === 51) resolve(received);
          else received.push(raw);
        };
      });
      expect(replies.map(raw => JSON.parse(raw))).toEqual([{ type: "notice-answer-result", id: "gate", receipts: [] }]);
    } finally {
      socket.close();
    }
  });

  test("T51: an old app posting empty account records receives only results", async () => {
    const f = relayFixture(false, { accountOpensAll: true });
    fixtures.push(f);
    const devices = f.app.context.services.devices;
    const older = await member(devices);
    const link = await relayConnection(f);
    caughtUp(f);
    await link.auth({ keys: older.keys, publicKey: older.spki, id: older.id });
    const post = async (body: unknown) => {
      const request = link.open("/api/account/records", { method: "POST", headers: [["content-type", "application/json"], ["x-herdr-machine", "1"]], body: "stream" });
      void request.stream.sendBody(new Response(JSON.stringify(body)).body!).catch(() => {});
      const response = await request.response;
      return await response.json() as { results: unknown[]; receipts?: unknown[] };
    };
    const target = await member(devices);
    const record = await block(target.spki, older);
    expect(await post({ records: [record] })).toEqual({ results: [], receipts: [{ id: record.id, outcome: "refused", reason: "record_invalid" }] });
    expect(devices.has(target.id)).toBe(true);
    // An old app that sends no block gets no receipts.
    expect(Object.keys(await post({ records: [] })).sort()).toEqual(["results"]);
  });
});
