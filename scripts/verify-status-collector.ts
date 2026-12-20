import { writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { fail, read, repo } from "./source-scan.ts";
import { parseSourceFile, printNode } from "./ts-api.ts";

export const pinsFile = ".claude/skills/verify-status-collector/pins.json";
const declarations = {
  "packages/protocol/agent-status.ts": ["isAgentAtRest", "isAgentBusy", "statusTime"],
  "apps/host/herdr-host/herdr-lifetime.ts": ["HerdrLifetime"],
  "apps/host/herdr-host/collector.ts": ["nonempty", "statusData", "parseStatusFrame", "parseFocusFrame", "parseStructureFrame", "collectorLifetime", "resilientSubscription", "startStatusCollector"],
  "apps/host/herdr/client.ts": ["subscribeEvents"],
  "apps/host/herdr/runtime-select.ts": ["subscribeRuntime"],
  "apps/host/herdr/wire.ts": ["wireSubscription"],
  "apps/host/herdr/legacy/socket.ts": ["socketSubscribe"],
};

export function collectorPins(source = read) {
  const pins: Record<string, string> = {};
  for (const [file, names] of Object.entries(declarations)) {
    const sf = parseSourceFile(file, source(file));
    for (const name of names) {
      const decl = sf.statements.find(s => (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name?.text === name);
      if (!decl) continue; // the missing key is drift too; the sync test prints the same procedure
      const code = printNode(decl);
      pins[`${file}#${name}`] = new Bun.CryptoHasher("sha256").update(code).digest("hex");
    }
  }
  return pins;
}

export function drift() {
  const expected: Record<string, string> = JSON.parse(read(pinsFile));
  const actual = collectorPins();
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])].filter(k => expected[k] !== actual[k]);
}

if (import.meta.main) {
  if (process.argv.includes("--record")) {
    const pins = collectorPins();
    for (const [file, names] of Object.entries(declarations)) {
      for (const name of names) if (!pins[`${file}#${name}`]) throw new Error(`missing ${file}#${name}`);
    }
    writeFileSync(join(repo, pinsFile), `${JSON.stringify(pins, null, 2)}\n`);
  } else fail(drift(), "Collector pins drifted: follow scripts/verify-status-collector.test.ts.");
}
