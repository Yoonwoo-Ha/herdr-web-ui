/** Pin the declarations and critical sections represented by ComposerLease.tla, not whole files. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { fail, read, repo } from "./source-scan.ts";
import { parseSourceFile, printNode } from "./ts-api.ts";

export const pinsFile = ".claude/skills/verify-composer-lease/pins.json";
const draft = "apps/web/src/lib/composerDraft.ts";
const composer = "apps/web/src/components/Composer.tsx";
const mover = "apps/web/src/lib/paneMove.ts";
const declarations = new Set(["SEND_LEASE_MS", "SENDING_PREFIX", "DRAFT_PREFIX", "AGENT_ONLY_PREFIX",
  "composerDraftKey", "agentOnlyKey", "sendLease", "underSendLock", "storageEventDraft", "onDraftStorage"]);
const members = new Set(["read", "inFlight", "refresh", "set", "restorePending", "markAgentOnly", "adoptMark",
  "isAgentOnly", "claim", "begin", "sendOf", "settle", "end", "move"]);

export function composerLeaseSlice(file: string, code: string): string {
  const sf = parseSourceFile(file, code, file === composer ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const parts: string[] = [];
  function visit(node: ts.Node, insideSend = false): void {
    const name = (ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node))
      && node.name && ts.isIdentifier(node.name) ? node.name.text : "";
    const call = ts.isCallExpression(node) ? node.expression.getText(sf) : "";
    const listener = ts.isIfStatement(node) && ts.isExpressionStatement(node.thenStatement)
      ? node.thenStatement.expression : undefined;
    const event = listener && ts.isCallExpression(listener) ? listener.arguments[0] : undefined;
    if ((file === draft && (declarations.has(name)
        || (members.has(name) && ts.isClassDeclaration(node.parent) && node.parent.name?.text === "ComposerDraftStore")
        || (event && ts.isStringLiteral(event) && event.text === "storage")))
      || (file === mover && call === "underSendLock")
      || (file === composer && insideSend && (["draft", "message", "sentComments", "claim", "ended", "acknowledged"].includes(name)
        || call === "underSendLock"))) {
      parts.push(printNode(node));
      return;
    }
    // a send's settle callback, up to the acknowledgement: whatever runs before it decides whether it runs at all
    const body = file === composer && insideSend && name === "settle" && ts.isVariableDeclaration(node) && node.initializer
      && ts.isArrowFunction(node.initializer) && ts.isBlock(node.initializer.body) ? node.initializer.body.statements : undefined;
    if (body) {
      const end = body.findIndex(statement => /\bconst acknowledged\b/.test(statement.getText(sf)));
      for (const statement of end < 0 ? body : body.slice(0, end + 1)) parts.push(printNode(statement));
      return;
    }
    node.forEachChild(child => visit(child, insideSend || name === "send"));
  }
  visit(sf);
  return parts.join("\n");
}

export function composerPins(): Record<string, string> {
  return Object.fromEntries([draft, composer, mover].map(file => {
    const slice = composerLeaseSlice(file, read(file));
    if (!slice) throw new Error(`No composer lease AST nodes found in ${file}`);
    return [file, new Bun.CryptoHasher("sha256").update(slice).digest("hex")];
  }));
}

export function drift(): string[] {
  const expected = JSON.parse(read(pinsFile));
  const actual = composerPins();
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
    .filter(file => expected[file] !== actual[file]);
}

if (import.meta.main) {
  if (process.argv.includes("--record")) {
    writeFileSync(join(repo, pinsFile), `${JSON.stringify(composerPins(), null, 2)}\n`);
  } else {
    fail(drift(), "Composer lease pins drifted: run bun test scripts/verify-composer-lease.test.ts for the verification procedure.");
    console.log("composer lease pins match");
  }
}
