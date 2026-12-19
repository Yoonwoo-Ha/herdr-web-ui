import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import * as ts from "typescript/ast";
import { readers } from "./dialogs/index.ts";
import { AGENT_SOURCES } from "./skills/index.ts";
import { HOME, files, ofRoles, read, under, within } from "../../scripts/source-scan.ts";
import { parseSourceFile } from "../../scripts/ts-api.ts";

// The top-level folders by role (scripts/ratchets/roots.json), so a move of one changes roots.json and nothing here.
const { host, hc, web, shared, scripts, docs, tui } = HOME;
// a path into the screen's own folder ("apps/tui/main.ts" once it moves), which is not an agent's /tui/ route
const screenPath = (folder: string) => new RegExp(`(^|[^\\w/.-])(?:\\.\\.?/)*${folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`, "g");

const registeredReaderIds = new Set(readers.map(({ id }) => id));
const emptyContext = (home: string) => ({
  home,
  cwd: null,
  repoRoot: null,
  env: null,
  roots: {},
});

function parse(source: string, fileName = "source.ts"): ts.SourceFile {
  const scriptKind = fileName.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : fileName.endsWith(".js") || fileName.endsWith(".mjs")
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS;
  return parseSourceFile(fileName, source, scriptKind);
}

function stripExpr(expression: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isTypeAssertion(expression)
  ) {
    return stripExpr(expression.expression);
  }
  return expression;
}

function forbiddenDeclarations(source: string, fileName?: string): string[] {
  const violations: string[] = [];
  const checkBinding = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) {
      if (name.text === "unrepresentable" || name.text === "TERMINAL_ONLY_COMMANDS") {
        violations.push(name.text);
      }
    } else {
      for (const element of name.elements) {
        if (ts.isBindingElement(element) && element.name !== undefined) checkBinding(element.name);
      }
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) {
      checkBinding(node.name);
    }
    node.forEachChild(visit);
  };
  visit(parse(source, fileName));
  return violations;
}

/**
 * The Codex approval adapter subscribes to its threads to receive their approvals (`thread/resume` with no overrides),
 * reads when a turn starts (`turn/started`), and starts a turn of the pane's own thread for a plain chat message to an
 * idle Codex (`turn/start`, never a command): those three names only, there.
 */
const CODEX_APPROVALS = { file: `${host}/approvals/codex.ts`, names: new Set(["thread/resume", "turn/started", "turn/start"]) };
const CODEX_OBSERVER = `${host}/agents/codex/codex-live.ts`;

/** OpenCode's command route, only where commands sent as data call it (docs/agent-commands.md#commands-sent-as-data). */
const OPENCODE_COMMAND = { file: `${host}/agents/opencode/opencode-service.ts`, text: "/api/session/${}/command" };

function forbiddenBoundaryLiterals(source: string, fileName?: string, screen = tui): string[] {
  const violations: string[] = [];
  const visit = (node: ts.Node): void => {
    const text = ts.isStringLiteralLikeNode(node)
      ? node.text
      : ts.isTemplateExpression(node)
        ? node.head.text + node.templateSpans.map((span) => "${}" + span.literal.text).join("")
        : undefined;
    if (text !== undefined && !(fileName === CODEX_APPROVALS.file && CODEX_APPROVALS.names.has(text))
      && !(fileName === CODEX_OBSERVER && (text === "thread/resume" || text === "turn/started"))
      && !(fileName === OPENCODE_COMMAND.file && text === OPENCODE_COMMAND.text)) {
      if (
        text.replace(screenPath(screen), "$1").includes("/tui/") ||
        ["service.ensure", "turn/start", "thread/resume", "skill.invoke"].some((method) => text.includes(method)) ||
        /\/api\/session\/[^/]+\/command(?:[/?#]|$)/.test(text) ||
        // Only the terminal attachment may take over, after an explicit user request.
        (text.includes("--takeover") && fileName !== `${host}/core/terminal-process.ts` && fileName !== `${host}/terminal/windows-control.ts`)
      ) {
        violations.push(text);
      }
    }
    node.forEachChild(visit);
  };
  visit(parse(source, fileName));
  return violations;
}

function forbiddenProcessOperations(source: string, fileName?: string): string[] {
  const violations: string[] = [];
  const isProcessModule = (node: ts.Expression | undefined): boolean =>
    node !== undefined &&
    ts.isStringLiteralLikeNode(node) &&
    (node.text === "node:child_process" || node.text === "child_process");
  const isBun = (expression: ts.Expression): boolean => {
    const node = stripExpr(expression);
    return (
      (ts.isIdentifier(node) && node.text === "Bun") ||
      (ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "globalThis" &&
        node.name.text === "Bun") ||
      (ts.isElementAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "globalThis" &&
        node.argumentExpression !== undefined &&
        ts.isStringLiteralLikeNode(node.argumentExpression) &&
        node.argumentExpression.text === "Bun")
    );
  };
  const spawnMember = (node: ts.Expression): string | undefined => {
    node = stripExpr(node);
    if (ts.isPropertyAccessExpression(node) && isBun(node.expression)) {
      return node.name.text;
    }
    if (ts.isElementAccessExpression(node) && isBun(node.expression) && node.argumentExpression !== undefined) {
      const argument = stripExpr(node.argumentExpression);
      if (ts.isStringLiteralLikeNode(argument)) return argument.text;
    }
    return undefined;
  };
  const hasSpawnBinding = (name: ts.BindingName): string[] => {
    if (ts.isIdentifier(name)) return [];
    return name.elements.flatMap((element) => {
      if (!ts.isBindingElement(element) || element.name === undefined) return [];
      const property = element.propertyName ?? element.name;
      let propertyName: string | undefined;
      if (ts.isIdentifier(property) || ts.isStringLiteralLikeNode(property)) {
        propertyName = property.text;
      } else if (ts.isComputedPropertyName(property) && ts.isStringLiteralLikeNode(property.expression)) {
        propertyName = property.expression.text;
      }
      const found = propertyName === "spawn" || propertyName === "spawnSync" ? [propertyName] : [];
      return [...found, ...hasSpawnBinding(element.name)];
    });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && isProcessModule(node.moduleSpecifier)) {
      violations.push("child_process import");
    } else if (ts.isExportDeclaration(node) && isProcessModule(node.moduleSpecifier)) {
      violations.push("child_process import");
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      isProcessModule(node.moduleReference.expression)
    ) {
      violations.push("child_process import");
    } else if (
      ts.isCallExpression(node) &&
      ((node.expression.kind === ts.SyntaxKind.ImportKeyword && isProcessModule(node.arguments[0])) ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require" &&
          isProcessModule(node.arguments[0])))
    ) {
      violations.push("child_process import");
    } else if (ts.isCallExpression(node)) {
      const member = spawnMember(node.expression);
      if (member === "spawn" || member === "spawnSync") {
        violations.push(`Bun.${member}`);
      }
    } else if (ts.isVariableDeclaration(node) && node.initializer !== undefined && isBun(node.initializer)) {
      violations.push(...hasSpawnBinding(node.name).map((member) => `Bun.${member} destructuring`));
    }
    node.forEachChild(visit);
  };
  visit(parse(source, fileName));
  return violations;
}

describe("agent command catalog conventions", () => {
  it("maps every dialog form to a registered reader", () => {
    const home = mkdtempSync(join(tmpdir(), "catalog-conventions-"));
    try {
      for (const [agent, source] of Object.entries(AGENT_SOURCES)) {
        const forms = Object.entries(source.forms ?? {}).flatMap(([command, commandForms]) =>
          commandForms.map((form) => ({ command, form })),
        );
        const discovered = source.discover(emptyContext(home));
        const discoveredForms = discovered.flatMap((command) =>
          (command.forms ?? []).map((form) => ({ command: command.name, form })),
        );
        for (const { command, form } of [...forms, ...discoveredForms]) {
          if (form.interaction === "dialog") {
            const dialog = "dialog" in form ? form.dialog : undefined;
            expect(
              registeredReaderIds.has(dialog ?? ""),
              `${agent} /${command} names unregistered dialog reader "${dialog ?? ""}"`,
            ).toBe(true);
          }
        }
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("covers every registered dialog reader in a server test", () => {
    const testFiles = ofRoles([host, hc], "**/*.test.ts").filter((file) => file !== `${host}/catalog.conventions.test.ts` && !file.startsWith(`${host}/fixtures/`));
    const testSources = testFiles.map((file) => [file, read(file)] as const);
    for (const { id } of readers) {
      const coveringFile = testSources.find(([, source]) => source.includes(id))?.[0];
      expect(coveringFile, `dialog reader "${id}" has no server test`).toBeDefined();
    }
  });

  it("pins every static builtin table", () => {
    for (const [agent, source] of Object.entries(AGENT_SOURCES)) {
      if (source.builtins.length > 0) {
        const pins = [source.pin ?? []].flat();
        expect(pins.length > 0 && pins.every((pin) => pin.trim() !== ""), `${agent} has builtins but no version pin`).toBeTrue();
      }
    }
  });

  it("does not declare unrepresentable catalog entries or terminal-only lists", () => {
    const candidates = [...under([host, hc], "**/*.{ts,mjs,js}"), within(scripts, "main.ts"), ...under([web], "**/*.{ts,tsx,mjs,js}")];
    for (const file of candidates) {
      expect(forbiddenDeclarations(read(file), file), `${file} declares forbidden catalog state`).toEqual([]);
    }
  }, 60_000);

  it("keeps non-test code inside the agent command boundaries", () => {
    const candidates = [
      ...under([host, hc], "**/*.{ts,tsx,mjs,js}"),
      within(scripts, "main.ts"),
      ...under([web], "**/*.{ts,tsx,mjs,js}"),
      ...under([shared], "**/*.{ts,tsx,mjs,js}"),
    ].filter((file) => !/\.(?:test|spec)\.[^.]+$/.test(file));
    for (const file of candidates) {
      const violations = forbiddenBoundaryLiterals(read(file), file);
      expect(
        violations,
        `${file} contains forbidden agent command literals: ${JSON.stringify(violations)}. ` +
          "Send commands through the catalog and normal terminal submit path, not raw agent API calls " +
          `(${docs}/agent-commands.md#the-three-contracts). Keep --takeover only in the user-requested terminal attachment path.`,
      ).toEqual([]);
    }
  }, 60_000);

  it("finds a forbidden command route, not an unrelated route", () => {
    expect(forbiddenBoundaryLiterals('const route = "/tui/command";')).toEqual(["/tui/command"]);
    expect(forbiddenBoundaryLiterals(`const entries = ["${HOME.tui}/main.ts", "/tui/command"];`, `${HOME.host}/platform/entries.ts`)).toEqual(["/tui/command"]);
    expect(forbiddenBoundaryLiterals('const route = "/tui/command";', undefined, "moved/tui")).toEqual(["/tui/command"]);
    expect(forbiddenBoundaryLiterals('const entries = ["moved/tui/main.ts", "../../moved/tui/x.ts"];', undefined, "moved/tui")).toEqual([]);
    expect(forbiddenBoundaryLiterals('const route = "http://x/moved/tui/command";', undefined, "moved/tui")).toEqual(["http://x/moved/tui/command"]);
    expect(forbiddenBoundaryLiterals('const route = "/api/pane/prompt/answer";')).toEqual([]);
  });

  it("allows takeover only in the user-requested terminal attachment path", () => {
    const source = 'args.push("--takeover");';
    expect(forbiddenBoundaryLiterals(source, `${host}/core/terminal-process.ts`)).toEqual([]);
    expect(forbiddenBoundaryLiterals(source, `${host}/other.ts`)).toEqual(["--takeover"]);
  });

  it("allows the native Codex observer to subscribe but never to start turns", () => {
    expect(forbiddenBoundaryLiterals('call("thread/resume"); listen("turn/started"); call("turn/start");', CODEX_OBSERVER)).toEqual(["turn/start"]);
    expect(forbiddenBoundaryLiterals('call("thread/resume");', `${host}/agents/codex/codex-daemon.ts`)).toEqual(["thread/resume"]);
  });

  it("keeps catalog readers and process metadata free of child processes", () => {
    const candidates = [
      ...under([host], "skills/*.ts"),
      ...[`${host}/panes/session-history.ts`, `${host}/agents/common/agent-version.ts`, `${host}/agents/codex/codex-daemon.ts`, `${host}/agents/common/catalog-sources.ts`].filter((file) =>
        files(file).includes(file),
      ),
    ];
    for (const file of candidates) {
      expect(forbiddenProcessOperations(read(file), file), `${file} uses a forbidden process operation`).toEqual([]);
    }
  });

  it("finds a child_process import", () => {
    expect(forbiddenProcessOperations('import { spawn } from "node:child_process";')).toEqual(["child_process import"]);
  });

  it("ignores a forbidden variable name in a string", () => {
    expect(forbiddenDeclarations('const title = "const unrepresentable";')).toEqual([]);
  });

  it("finds forbidden variable declarations", () => {
    expect(forbiddenDeclarations("const unrepresentable = [];")).toEqual(["unrepresentable"]);
  });

  it("finds a Bun spawn call but not a socket connection", () => {
    expect(forbiddenProcessOperations('Bun.spawn(["not-executed"]);')).toEqual(["Bun.spawn"]);
    expect(forbiddenProcessOperations('Bun.connect({ unix: path, socket });')).toEqual([]);
  });
});
