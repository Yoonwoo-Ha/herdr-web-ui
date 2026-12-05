import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MuxEngine } from "../../../shared/relay-mux-engine.ts";
import { explore, type Bound } from "./explore.ts";
import type { Rule } from "./oracle.ts";

export const enginePath = "shared/relay-mux-engine.ts";
const root = resolve(import.meta.dir, "../../..");
interface Mutation { readonly from: string; readonly to: string; readonly rule: Rule }
interface Run extends Bound { readonly name: string; readonly mutation?: Mutation }
const broken = (name: string, scenario: Bound["scenario"], mutation: Mutation): Run =>
  ({ name: `broken-${name}`, scenario, deviations: 0, mutation });
export const runs: readonly Run[] = [
  { name: "http", scenario: "http", deviations: Infinity },
  { name: "ws", scenario: "ws", deviations: Infinity },
  { name: "stop", scenario: "stop", deviations: 3 },
  { name: "reset", scenario: "reset", deviations: Infinity },
  { name: "timeout", scenario: "timeout", deviations: Infinity },
  { name: "mixed", scenario: "mixed", deviations: 3 },
  { name: "credit", scenario: "credit", deviations: 2 },
  { name: "pressure", scenario: "pressure", deviations: 2 },
  { name: "ws-window", scenario: "ws-window", deviations: 1 },
  broken("credit", "credit", { from: "if (blocked) {", to: "if (false && blocked) {", rule: "CreditRespected" }),
  broken("bulk", "pressure", { from: "this.bulkFlight + entry.wire <= MUX_FLIGHT.bulk", to: "true", rule: "FlightCaps" }),
  broken("ordinary", "pressure", { from: "this.ordinaryFlight + entry.wire <= MUX_FLIGHT.ordinary", to: "true", rule: "FlightCaps" }),
  broken("control", "pressure", { from: "return this.controlFlight + entry.wire <= MUX_FLIGHT.control;", to: "return true;", rule: "FlightCaps" }),
  broken("receipt-bypass", "pressure", { from: "if (receipt) {", to: "if (receipt && this.controlFlight < MUX_FLIGHT.control) {", rule: "Progress" }),
  broken("receipt", "http", { from: "this.ledger[0].through <= through", to: "this.ledger[0].through < through", rule: "ReceiptSymmetry" }),
  broken("count-received", "http", { from: "if (frame.type !== FrameType.RECEIVED && this.active)", to: "if (this.active)", rule: "ReceiptSymmetry" }),
  broken("progress", "credit", { from: "stream.sent - stream.peerConsumed + BigInt(entry.payloadBytes)", to: "stream.sent + BigInt(entry.payloadBytes)", rule: "Progress" }),
  { ...broken("unread-end", "http", { from: "finishBody(): void {\n    this.deliver();", to: "finishBody(): void {\n    this.chunks.length = 0;\n    this.deliver();", rule: "Progress" }), deviations: Infinity },
  broken("ws-window", "ws-window", { from: "stream.sendWindow = stream.receiveWindow = LIMITS_V1.ws_window_bytes;", to: "stream.receiveWindow = LIMITS_V1.ws_window_bytes; stream.sendWindow = 65536;", rule: "Progress" }),
  broken("reservation", "http", { from: "this.reserved -= stream.reservation;", to: "this.reserved -= stream.metadataBytes;", rule: "ReservationBalance" }),
  broken("cleanup", "reset", { from: "if (stream.cleanupPending) return;", to: "/* retire without waiting */", rule: "ReservationBalance" }),
];

export function mutate(source: string, edit: Mutation): string {
  if (source.split(edit.from).length !== 2) throw new Error(`mutation must match ${enginePath} exactly once: ${edit.from}`);
  return source.replace(edit.from, edit.to);
}

export async function check(run: Run) {
  if (!run.mutation) return explore(run);
  const source = mutate(readFileSync(join(root, enginePath), "utf8"), run.mutation);
  const scratch = mkdtempSync(join(tmpdir(), "verify-relay-mux-"));
  try {
    const file = join(scratch, "engine.ts");
    writeFileSync(file, source.replace(/from "\.\/([^"]+)"/g, (_match, path: string) => `from ${JSON.stringify(join(root, "shared", path))}`));
    const copy: { MuxEngine: typeof MuxEngine } = await import(file);
    return await explore(run, copy.MuxEngine);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const name = process.argv[2];
  if (name === "--list") console.log(runs.map(r => r.name).join("\n"));
  else {
    const selected = name === undefined ? runs : runs.filter(r => r.name === name);
    if (!selected.length) throw new Error(`unknown run: ${name} (use --list)`);
    for (const run of selected) {
      const r = await check(run);
      const ok = r.broken?.rule === run.mutation?.rule;
      console.log(`${ok ? "ok" : "WRONG"} ${run.name}: ${r.broken?.rule ?? "holds"}; executions=${r.executions} finished=${r.finishes} slept=${r.slept} depth=${r.depth} ms=${r.ms.toFixed(0)}`);
      if (r.broken) console.log(`  ${r.broken.path.join(" -> ") || "setup"}: ${r.broken.why}`);
      if (!ok) process.exitCode = 1;
    }
  }
}
