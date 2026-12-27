import { writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { fail, read, repo } from "./source-scan.ts";
import { parseSourceFile, printNode } from "./ts-api.ts";

export const pinsPath = ".claude/skills/verify-relay-mux/pins.json";
const engine = "packages/mux/relay-mux-engine.ts";
const wire = "packages/mux/relay-mux.ts";
const resume = "packages/mux/relay-resume.ts";

// Declarations whose decisions the workload, wire accounting and action independence rely on.
// Pin each decision group separately so drift points to what actually needs re-verification.
const slices = [
  [wire, "v1", "MAX_FRAME_BYTES WS_START_CAPACITY WS_CONTINUATION_CAPACITY LIMITS_V1"],
  [engine, "policy", "KiB MiB MUX_FLIGHT MUX_RECEIVE_RESERVATION_BYTES classify"],
  [engine, "selection", "MuxEngine.entry MuxEngine.enqueue MuxEngine.enqueueControl MuxEngine.kick MuxEngine.fitsBulk MuxEngine.fits MuxEngine.ready MuxEngine.ordinary MuxEngine.control MuxEngine.select"],
  [engine, "wire", "MuxEngine.pump MuxEngine.receive MuxEngine.dispatch MuxEngine.httpFrame MuxEngine.receipt MuxEngine.consume"],
  [engine, "retirement", "MuxEngine.admit MuxEngine.dropQueue MuxEngine.dropAcceptance MuxEngine.reserve MuxEngine.release MuxEngine.cleanup MuxEngine.dispose MuxEngine.retire MuxEngine.reset"],
  [engine, "body", "HttpStream.constructor HttpStream.accept HttpStream.headers HttpStream.write HttpStream.end HttpStream.receiveData HttpStream.finishBody HttpStream.deliver HttpStream.stopRequest HttpStream.stopUpload HttpStream.failBody"],
  [engine, "socket", "WsStream.accept WsStream.send WsStream.receiveFragment WsStream.deliver WsStream.close WsStream.closeSent WsStream.receiveClose WsStream.finishClose WsStream.notify WsStream.fail MuxEngine.timer"],
  // what the oracle reads (stats, senderIdle, active, failureCode, live) and what the pinned methods call into
  [engine, "accounting", "add64 check MuxEngine.constructor MuxEngine.authenticate MuxEngine.active MuxEngine.failureCode MuxEngine.stats MuxEngine.senderIdle MuxEngine.refreshIdle MuxEngine.fail MuxEngine.oversizedMessage MuxEngine.openHttp MuxEngine.openWs MuxEngine.touch MuxEngine.retainMetadata MuxEngine.releaseMetadata MuxEngine.canQueue MuxEngine.releaseEntry Bucket.take"],
  // what the resume scenario's adapter calls on the engine: the authenticated count, the rested allowance and the replay grant
  [engine, "resume", "MuxEngine.reconcile MuxEngine.restAfterSuspension MuxEngine.grantReceive MuxEngine.receiveBurst Bucket.constructor Bucket.ready Bucket.rest Bucket.grant Bucket.capacity"],
  [engine, "stream", "MuxStream.constructor MuxStream.live MuxStream.reset MuxStream.fail HttpStream.fail HttpStream.cancelSource WsStream.onMessage WsStream.reject WsStream.closedByPeer WsStream.peerClosed WsStream.discardIncoming"],
] as const;

/** Every declaration under a name: a getter and its setter (or overloads) are all pinned, not the last one read. */
function declarations(file: string, source: string): Map<string, ts.Node[]> {
  const sf = parseSourceFile(file, source);
  const nodes = new Map<string, ts.Node[]>();
  const add = (name: string, node: ts.Node): void => { nodes.set(name, [...nodes.get(name) ?? [], node]); };
  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) add(decl.name.getText(sf), decl);
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) add(stmt.name.text, stmt);
    else if (ts.isClassDeclaration(stmt) && stmt.name) {
      for (const member of stmt.members) {
        const name = ts.isConstructorDeclaration(member) ? "constructor" : ts.getNameOfDeclaration(member)?.getText(sf);
        if (name) add(`${stmt.name.text}.${name}`, member);
      }
    }
  }
  return nodes;
}

export function computePins(source = read): Record<string, string> {
  const files = { [engine]: declarations(engine, source(engine)), [wire]: declarations(wire, source(wire)), [resume]: declarations(resume, source(resume)) };
  const pins: Record<string, string> = {};
  // every field of the engine's classes: initial counters and schedule cursors decide the checked runs too
  const fields = [...files[engine]].filter(([name, nodes]) => /^(MuxEngine|MuxStream|HttpStream|WsStream|Bucket)\./.test(name)
    && nodes.some(node => ts.isPropertyDeclaration(node))).map(([name]) => name).join(" ");
  // the resume scenario's adapter: its buffer, counts and clock, every member and field, and what they read
  const adapter = ["RESUME_TIMER_GRACE_MS RESUME_MAX_FRAMES counted receiptFrame",
    ...[...files[resume].keys()].filter(name => /^(ResumeAdapter|ResumeClock)\./.test(name))].join(" ");
  for (const [file, group, names] of [...slices, [engine, "fields", fields] as const, [resume, "adapter", adapter] as const]) {
    const parts = names.split(" ").map(name => {
      const found = files[file].get(name);
      // A removed method must trip the same pin test (with the procedure), not hash stale bytes.
      return found ? found.map(node => printNode(node)).join("\n") : `<absent ${name}>`;
    });
    pins[`${file}#${group}`] = new Bun.CryptoHasher("sha256").update(parts.join("\n")).digest("hex");
  }
  return pins;
}

export function drift(): string[] {
  const expected = JSON.parse(read(pinsPath));
  const actual = computePins();
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])].filter(key => expected[key] !== actual[key]);
}

export const procedure = [
  "The verified relay mux code changed in the slices below.",
  "1. Read those decisions and .claude/skills/verify-relay-mux/README.md. Update the workload, oracle, independence argument and broken variants if their assumptions changed.",
  "2. Run bun .claude/skills/verify-relay-mux/check.ts (or use --list, then bun .claude/skills/verify-relay-mux/check.ts <run>); all runs one after another take about five minutes. All real runs must finish; each broken run must find its named rule.",
  "3. Investigate any unexpected path on the actual pair. Only then run bun scripts/verify-relay-mux.ts --record and commit pins.json with the change. Give the runs' results in the pull request, not in README.md.",
].join("\n");

if (import.meta.main) {
  if (process.argv[2] === "--record") writeFileSync(join(repo, pinsPath), `${JSON.stringify(computePins(), null, 2)}\n`);
  else fail(drift(), procedure);
}
