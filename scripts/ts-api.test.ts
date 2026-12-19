import { describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ast from "typescript/ast";
import { ModuleKind, ModuleResolutionKind, ScriptTarget } from "typescript/sync";
import { findLeftovers, RUN_TOKEN } from "./test-leftovers.ts";
import { closeTsApi, createTsApi, getTsApi, parseDiagnostics, parseSourceFile, printNode } from "./ts-api.ts";

describe("scripts/ts-api", () => {
  it("parses TypeScript and TSX source files and retains AST usability after remote lease disposal", () => {
    const sf = parseSourceFile("example.tsx", "export const greeting = (name: string) => <span>{name}</span>;\n");
    expect(sf.statements).toHaveLength(1);
    const stmt = sf.statements[0]!;
    expect(ast.isVariableStatement(stmt)).toBe(true);
    expect(stmt.getText(sf)).toContain("<span>{name}</span>");
    expect(sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line).toBe(0);
    expect(sf.getChildren(sf).length).toBeGreaterThan(0);

    // Explicit ScriptKind override
    const jsSf = parseSourceFile("virtual.ts", "const x = 1;\n", ast.ScriptKind.JS);
    expect(jsSf.scriptKind).toBe(ast.ScriptKind.JS);
  });

  it("reports zero diagnostics on valid files and accurate syntactic diagnostics on malformed files", () => {
    const valid = "export const ok = { a: 1, b: 'two' };\n";
    const validSf = parseSourceFile("valid.ts", valid);
    expect(parseDiagnostics("valid.ts", valid, validSf)).toEqual([]);

    const cases = [
      { code: "export const bad = { a: };\n", expectedLine: 1 },
      { code: "const x = 1;\nconst y = ;\n", expectedLine: 2 },
      { code: "function () {\n  return 1;\n}\n", expectedLine: 1 },
      { code: "const s = 'unterminated\n", expectedLine: 1 },
    ];
    for (const { code, expectedLine } of cases) {
      const sf = parseSourceFile("bad.ts", code);
      const diags = parseDiagnostics("bad.ts", code, sf);
      expect(diags.length).toBeGreaterThan(0);
      expect(diags[0]!.line).toBe(expectedLine);
      expect(diags[0]!.message.length).toBeGreaterThan(0);
    }
  });

  it("prints AST nodes with comments stripped by default", () => {
    const sf = parseSourceFile("print.ts", "// leading comment\nexport function add(a: number, b: number) {\n  /* inner */\n  return a + b;\n}\n");
    const printed = printNode(sf.statements[0]!);
    expect(printed).toContain("export function add(a: number, b: number)");
    expect(printed).not.toContain("leading comment");
    expect(printed).not.toContain("inner");
  });

  it("supports createProgram and TypeChecker queries", () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-ts-api-prog-"));
    try {
      const dep = join(dir, "dep.ts");
      const entry = join(dir, "entry.ts");
      writeFileSync(dep, "export interface Widget { readonly count: number; }\nexport type Mode = 'fast' | 'safe';\n");
      writeFileSync(entry, "import type { Mode, Widget } from './dep.ts';\nexport const w: Widget = { count: 3 };\nexport type { Mode };\n");

      using prog = getTsApi().createProgram([entry], {
        noEmit: true,
        allowImportingTsExtensions: true,
        module: ModuleKind.ESNext,
        moduleResolution: ModuleResolutionKind.Bundler,
        target: ScriptTarget.ESNext,
        skipLibCheck: true,
        types: [],
      });
      const checker = prog.getProject().checker;
      const modSym = checker.getSymbolOfSourceFile(entry);
      expect(modSym).toBeDefined();
      const exported = checker.getExportsOfModule(modSym!).map((s) => s.name).sort();
      expect(exported).toEqual(["Mode", "w"]);

      const sf = prog.getSourceFile(entry)!;
      const decl = sf.statements.filter(ast.isVariableStatement)[0]!.declarationList.declarations[0]!;
      const type = checker.getTypeAtLocation(decl);
      const countProp = type.getProperty("count");
      expect(countProp).toBeDefined();
      expect(String(countProp!.declarations[0]!.path)).toBe(
        prog.getCanonicalFileName(dep.replaceAll("\\", "/")),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports parseConfigFile and readConfigFile on JSONC tsconfigs", () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-ts-api-cfg-"));
    try {
      writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
      const cfgPath = join(dir, "tsconfig.json");
      writeFileSync(cfgPath, "{\n  // comment\n  \"compilerOptions\": { \"strict\": true, },\n  \"include\": [\"*.ts\"]\n}\n");

      const read = getTsApi().readConfigFile(cfgPath);
      expect(read.error).toBeUndefined();
      expect((read.config as { include?: string[] }).include).toEqual(["*.ts"]);

      const parsed = getTsApi().parseConfigFile(cfgPath);
      expect(parsed.errors).toEqual([]);
      expect(parsed.fileNames.map(String)).toEqual([join(dir, "a.ts").replaceAll("\\", "/")]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles large files (>64KB) cleanly", () => {
    const lines = Array.from({ length: 2500 }, (_, i) => `export const item_${i}: number = ${i};`);
    const code = `${lines.join("\n")}\n`;
    expect(code.length).toBeGreaterThan(64 * 1024);
    const sf = parseSourceFile("large.ts", code);
    expect(sf.statements).toHaveLength(2500);
    expect(parseDiagnostics("large.ts", code, sf)).toEqual([]);
  });

  it("handles requests and responses exceeding the 4 MiB shared buffer via chunking", () => {
    // 5+ MiB valid source file forces both request chunking and binary AST response chunking.
    const line = "export const paddedIdentifierName = \"0123456789abcdef0123456789abcdef\";\n";
    const count = Math.ceil((4.5 * 1024 * 1024) / line.length);
    const huge = line.repeat(count);
    expect(huge.length).toBeGreaterThan(4 * 1024 * 1024);
    const sf = parseSourceFile("huge.ts", huge);
    expect(sf.statements).toHaveLength(count);
  }, 30_000);

  it("leaves zero tsc --api child processes after a child process exits without calling closeTsApi", async () => {
    const tsApiUrl = new URL("./ts-api.ts", import.meta.url).href;
    const probe = [
      `import { BunSyncTransport, parseSourceFile } from ${JSON.stringify(tsApiUrl)};`,
      `import { API as SyncAPI } from "typescript/sync";`,
      `const transport = new BunSyncTransport();`,
      `const api = new SyncAPI({ transport });`,
      `using rsf = api.createSourceFile("probe.ts", "export const ok = 42;");`,
      `if (rsf.sourceFile.statements.length !== 1) process.exit(2);`,
      `const sf2 = parseSourceFile("probe2.ts", "export const y = 2;");`,
      `if (sf2.statements.length !== 1) process.exit(3);`,
      `console.log(String(transport.childPid));`,
      `// Deliberately exit WITHOUT calling api.close() or closeTsApi()`,
    ].join("\n");

    const token = randomUUID();
    const child = Bun.spawn([process.execPath, "-e", probe], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, [RUN_TOKEN]: token },
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(stderr).toBe("");
    expect(code).toBe(0);
    const pid = Number(stdout.trim());
    expect(Number.isInteger(pid) && pid > 0).toBe(true);

    // Poll briefly for OS reaping of the killed child processes.
    let alive = true;
    for (let i = 0; i < 40; i++) {
      try {
        process.kill(pid, 0);
        await Bun.sleep(25);
      } catch {
        alive = false;
        break;
      }
    }
    expect(alive).toBe(false);

    if (process.platform === "linux") {
      let leftovers = (await findLeftovers(0, token))?.found ?? [];
      for (let i = 0; i < 40 && leftovers.length > 0; i++) {
        await Bun.sleep(25);
        leftovers = (await findLeftovers(0, token))?.found ?? [];
      }
      expect(leftovers).toEqual([]);
    }
  });

  it("supports isolated createTsApi() and idempotent closeTsApi()", () => {
    using isolated = createTsApi();
    using rsf = isolated.createSourceFile("iso.ts", "export const n = 7;\n");
    expect(rsf.sourceFile.statements).toHaveLength(1);
    closeTsApi();
    closeTsApi();
    // Re-initializes cleanly on next use
    const sf = parseSourceFile("reinit.ts", "export const m = 8;\n");
    expect(sf.statements).toHaveLength(1);
  });
});
