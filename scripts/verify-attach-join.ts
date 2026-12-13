import { writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-api";
import { fail, read, repo } from "./source-scan.ts";
import { processFile, registryFile } from "../.claude/skills/verify-attach-join/mutants.ts";

export const pinPath = ".claude/skills/verify-attach-join/pins.json";
const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
const owners: Record<string, readonly string[]> = {
  [registryFile]: ["attach", "ensureAttachment", "joinCoreScreen", "detach", "closeAttachment", "dropOutput", "reconcileOutput", "sendOutput", "requestRepaint", "drivePty", "resizePty", "resize", "pty-ack"],
  [processFile]: ["MAX_REPLAY_BYTES", "paneGrid", "terminalInfoFor", "spawnAttachment"],
  "apps/host/core/attach-batch.ts": ["AttachBatch"],
  "apps/host/herdr-core/attach-session.ts": ["ASK_DISPLAY", "FOCUS_ON", "CLEAR_HISTORY", "PAINT_END", "PAINT_ENDED", "CoreAttachSession.constructor", "observe", "winch"],
  "apps/host/terminal/output-window.ts": ["ReplayBuffer", "OutputWindow"],
};

/** Named slices in traversal order. In spawnAttachment omit only the positive mirror branch,
 * retaining its guard and the position of its branch relative to PTY creation. */
export function slices(file: string, text: string): Record<string, string> {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const parts: Record<string, string[]> = {};
  const print = (n: ts.Node) => printer.printNode(ts.EmitHint.Unspecified, n, sf);
  function visit(node: ts.Node) {
    if (ts.isVariableStatement(node) && ts.isSourceFile(node.parent)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && owners[file]?.includes(decl.name.text))
          (parts[decl.name.text] ??= []).push(print(decl));
      }
    } else if (ts.isConstructorDeclaration(node) && ts.isClassDeclaration(node.parent)) {
      const name = `${node.parent.name?.text}.constructor`;
      if (owners[file]?.includes(name)) (parts[name] ??= []).push(print(node));
    } else if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isMethodDeclaration(node)) {
      const name = node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) ? node.name.text : "";
      if (owners[file]?.includes(name)) {
        const body = name === "spawnAttachment" && ts.isFunctionDeclaration(node) && node.body
          ? node.body.statements.map(s => ts.isIfStatement(s) && ts.isIdentifier(s.expression) && s.expression.text === "mirrored" && !s.elseStatement
            ? "if (mirrored) <mirror>" : print(s)).join("\n")
          : print(node);
        (parts[name] ??= []).push(body);
        return;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return Object.fromEntries((owners[file] ?? []).map(name => {
    if (!parts[name]?.length) throw new Error(`missing pin owner ${file}#${name}; ${procedure}`);
    return [`${file}#${name}`, new Bun.CryptoHasher("sha256").update(parts[name].join("\n")).digest("hex")];
  }));
}
export function computePins() {
  return Object.assign({}, ...Object.keys(owners).map(file => slices(file, read(file)))) as Record<string, string>;
}
export const procedure = `PROCEDURE: Read the changed terminal slices and .claude/skills/verify-attach-join/README.md.
Check the event boundaries, the fixture's external contracts and the independent wire/process observations.
Run bun .claude/skills/verify-attach-join/check.ts (or pass a name from --list).
The unmodified runs must hold except documented findings; each broken-* must break its named rule.
Replay any unexpected trace before changing the oracle. Only then run bun scripts/verify-attach-join.ts --record and commit pins.json.`;
export function checkPins() {
  const current = computePins();
  const expected: Record<string, string> = JSON.parse(read(pinPath));
  fail([...new Set([...Object.keys(expected), ...Object.keys(current)])].filter(key => expected[key] !== current[key]), procedure);
}
if (import.meta.main) {
  if (process.argv[2] === "--record") writeFileSync(join(repo, pinPath), `${JSON.stringify(computePins(), null, 2)}\n`);
  else checkPins();
}
