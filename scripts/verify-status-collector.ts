import { writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-api";
import { fail, read, repo } from "./source-scan.ts";

export const pinsFile = ".claude/skills/verify-status-collector/pins.json";
const declarations = {
  "server/collector.ts": ["parseStatusFrame", "parseStructureFrame", "resilientSubscription", "startStatusCollector"],
  "server/herdr/client.ts": ["subscribeEvents"],
};

export function collectorPins(source = read) {
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
  const pins: Record<string, string> = {};
  for (const [file, names] of Object.entries(declarations)) {
    const sf = ts.createSourceFile(file, source(file), ts.ScriptTarget.Latest, true);
    for (const name of names) {
      const decl = sf.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === name);
      if (!decl) continue; // the missing key is drift too; the sync test prints the same procedure
      const code = printer.printNode(ts.EmitHint.Unspecified, decl, sf);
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
