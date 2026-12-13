/** A foreground Pi with a real extension socket, so the host can verify a queued send. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPiAskBridge } from "../../apps/host/integrations/pi-ask.ts";
import { PI_ASK_BRIDGE_DIRECTORY } from "../../packages/protocol/pi-ask-bridge.ts";

const profile = process.env.PI_CODING_AGENT_DIR;
assert.ok(profile);
const socketPath = join(profile, PI_ASK_BRIDGE_DIRECTORY, `${process.pid}.sock`);
const events = new EventEmitter();
const bridge = createPiAskBridge({
  socketPath,
  events: {
    on(key, cb) { events.on(key, cb); return () => events.off(key, cb); },
    emit(key, data) { events.emit(key, data); },
  },
});
const session = join(profile, "sessions", "test.jsonl");
const branch = [
  { type: "message", id: "prompt", parentId: null, message: { role: "user", content: "Start" } },
  { type: "message", id: "reply", parentId: "prompt", message: { role: "assistant", content: [{ type: "text", text: "Working" }] } },
];
await bridge.start({ hasUI: true, sessionManager: { getSessionFile: () => session, getBranch: () => branch } });
assert.ok(existsSync(socketPath));
// The bridge unrefs its listener; the foreground TUI normally owns the process lifetime.
process.stdin.resume();
// Publish the transcript only after the foreground process can confirm its branch.
mkdirSync(join(profile, "sessions"));
const header = { type: "session", version: 3, id: "queue" };
writeFileSync(session, [header, ...branch].map(entry => JSON.stringify(entry) + "\n").join(""));
