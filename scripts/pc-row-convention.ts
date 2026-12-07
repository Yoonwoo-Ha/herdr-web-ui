import { relative, resolve } from "node:path";
import ts from "typescript-api";
import { files, repo } from "./source-scan.ts";

// The connection line formats its own LineState; the reason formatter translates an already-built PcReach.
// Neither exception permits inspecting a PcStatus, even inside those files.
const READERS = new Map<string, string | null>([
  ["src/lib/relay/pcStatus.ts", null],
  ["src/components/ConnectionLine.tsx", "src/components/ConnectionLine.tsx"],
  ["src/lib/relay/pcReachability.ts", "src/components/relayPcState.tsx"],
]);
const FIELDS = new Set(["kind", "reason", "previous"]);
const GATES = new Set(["pcReachability", "pcOpenability", "accountOpenablePcs", "accountOtherRows"]);
const ACCOUNT_ROW = "src/lib/account/myPcs.ts";
const ACCOUNT_READERS = new Set([ACCOUNT_ROW, "src/lib/relay/pcOpenability.ts"]);
// one glob per directory: Bun.Glob matches nothing for a brace set whose entries hold a "/" ({src,server}/** is fine)
export const pcSurfaces = (): string[] => ["src/components", "src/lib/relay", "src/lib/account"].flatMap((dir) => files(`${dir}/**/*.{ts,tsx}`))
  .filter((file) => !file.includes(".test.")).map((file) => file.replaceAll("\\", "/"));

/** Inspect the read, not how its result gets compared: this also covers switches, includes and destructuring. */
export function pcRowOffenders(surfaces: readonly string[] = pcSurfaces()): string[] {
  const program = ts.createProgram(surfaces.map((file) => resolve(repo, file)), {
    target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX, strict: true, noEmit: true, skipLibCheck: true,
  });
  const checker = program.getTypeChecker();
  const offenders: string[] = [];
  for (const file of surfaces) {
    const component = file.startsWith("src/components/");
    const source = program.getSourceFile(resolve(repo, file));
    if (!source) throw new Error(`Missing PC surface source: ${file}`);
    const report = (node: ts.Node) => {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      offenders.push(`${file}:${line + 1}: ${node.getText(source)}`);
    };
    const field = (receiver: ts.Node, name: string, node: ts.Node) => {
      // Includes a gate taken from a namespace or destructured under another name.
      if (component && GATES.has(name)) { report(node); return; }
      if (name !== "accountOpen" && !(component && FIELDS.has(name))) return;
      const type = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
      const forbidden = (type.isUnion() ? type.types : [type]).some((part) => part.getProperty(name)?.declarations?.some((decl) => {
        const owner = relative(repo, decl.getSourceFile().fileName).replaceAll("\\", "/");
        // The shell legitimately reads Attempt.accountOpen, a key already chosen by the gate, not MyPc.accountOpen.
        if (name === "accountOpen") return owner === ACCOUNT_ROW && !ACCOUNT_READERS.has(file);
        return READERS.has(owner) && READERS.get(owner) !== file;
      }));
      if (forbidden) report(node);
    };
    const elementField = (receiver: ts.Node, key: ts.Expression, node: ts.Node): void => {
      if (ts.isStringLiteralLike(key)) { field(receiver, key.text, node); return; }
      const type = checker.getTypeAtLocation(key);
      if ((type.isUnion() ? type.types : [type]).some((part) => part.isStringLiteral() && part.value === "accountOpen")) {
        field(receiver, "accountOpen", node);
      }
    };
    function visit(node: ts.Node): void {
      if (ts.isPropertyAccessExpression(node)) field(node.expression, node.name.text, node);
      else if (ts.isElementAccessExpression(node)) elementField(node.expression, node.argumentExpression, node);
      else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const key = node.propertyName ?? node.name;
        if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) field(node.parent, key.text, node);
        else if (ts.isComputedPropertyName(key)) elementField(node.parent, key.expression, node);
      }
      if (component && ts.isImportSpecifier(node) && !node.isTypeOnly && !node.parent.parent.isTypeOnly && GATES.has((node.propertyName ?? node.name).text)) report(node);
      if (component && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && GATES.has(node.expression.text)) report(node.expression);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return offenders;
}
