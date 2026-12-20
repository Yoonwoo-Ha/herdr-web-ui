import { describe, expect, it } from "bun:test";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { files, isTestCode, ofRoles, resolveSource, roleOf, rolesOf, stripComments, under, within } from "./source-scan.ts";

describe("stripComments", () => {
  it("reads a regex literal as one, so a quote or backtick in it opens no string", () => {
    const regexes = ["/^\\| `([^`]+)` \\| (\\w+)/", "/['\"]/g", "/[/`]/"];
    const code = [`const row = ${regexes[0]};`, `const quote = x.split(${regexes[1]});`, `if (${regexes[2]}.test(s)) {}`, "await new Promise(setImmediate); // after"].join("\n");
    const blank = (regex: string) => `/${" ".repeat(regex.lastIndexOf("/") - 1)}${regex.slice(regex.lastIndexOf("/"))}`;
    expect(stripComments(code, { strings: true }).split("\n")).toEqual([
      `const row = ${blank(regexes[0]!)};`, `const quote = x.split(${blank(regexes[1]!)});`, `if (${blank(regexes[2]!)}.test(s)) {}`,
      "await new Promise(setImmediate);         ",
    ]);
    expect(stripComments(code)).toBe(code.replace(" // after", "         "));
    // a long comment does not hide the token before a slash: here a value, so it divides
    const long = "x = total\n// " + "y".repeat(300) + "\n/ 2 / `t`;";
    expect(stripComments(long, { strings: true }).split("\n")[2]).toBe("/ 2 / ` `;");
  });

  it("still reads a slash after a value as division", () => {
    for (const code of ["const half = total / 2; const s = 'a/b';", "f(x) / g(y) / 'z'", "a[1] / 2 / `t`", "i++ / 2 / `t`", "o.return / 2 / `t`", "const of = 8; const n = of / 2 / `t`;",
      // a `}` closing a template's `${` (which the reader does not track) or a JSX attribute, then a slash
      "const p = `a ${f(`${h}/.config`)} b`;", "<A b={c} /><B d={`x/y`} />"]) {
      expect(stripComments(code, { strings: true })).toBe(code.replace(/(['`])[^'`]*\1/g, (s) => s[0] + " ".repeat(s.length - 2) + s[0]));
    }
  });
});

describe("isTestCode", () => {
  it("tells tests, fakes, fixtures and test helpers from the code they test", () => {
    const test = ["apps/host/a.test.ts", "apps/web/src/b.live.test.tsx", "apps/host/core/status.fake.ts", "packages/mux/account-service-fake.ts", "apps/web/src/lib/settings.legacy-fixture.ts", "apps/host/relay/test-helpers.ts", "apps/web/src/lib/x/fixture.test-support.ts", "apps/host/fixtures/launcher.ts", "apps/tui/testing/pty.ts"];
    expect(test.filter((file) => !isTestCode(file))).toEqual([]);
    expect(["apps/host/a.ts", "apps/web/src/testing.tsx", "apps/host/test-session.ts", "apps/web/src/lib/fixtureRows.ts"].filter(isTestCode)).toEqual([]);
  });
});

describe("resolveSource", () => {
  it("finds the file an import loads as Bun does, whatever extension it is written with", () => {
    const known = new Set(["apps/host/a.ts", "apps/host/b.tsx", "apps/host/c.mts", "apps/host/d.js", "apps/host/dir/index.ts"]);
    expect(["./a.ts", "./a.js", "./a", "./b.js", "./b.jsx", "./c.mjs", "./c", "./d.js", "./dir", "./e.js"].map((specifier) => resolveSource(`apps/host/${specifier.slice(2)}`, known)))
      .toEqual(["apps/host/a.ts", "apps/host/a.ts", "apps/host/a.ts", "apps/host/b.tsx", "apps/host/b.tsx", "apps/host/c.mts", "apps/host/c.mts", "apps/host/d.js", "apps/host/dir/index.ts", undefined]);
  });
});

describe("files", () => {
  it("lists the files a pattern matches", () => {
    expect(files("scripts/source-scan.ts")).toEqual(["scripts/source-scan.ts"]);
    expect(files("scripts/source-scan*.ts")).toContain("scripts/source-scan.test.ts");
  });

  it("refuses a pattern that matches nothing, so a check never passes over no files", () => {
    expect(() => files("no-such-folder/**/*.ts")).toThrow("No file matches no-such-folder/**/*.ts");
    // a brace holding a "/" matches nothing in Bun.Glob, though both folders exist
    expect(() => files("{apps/web/src/components,apps/web/src/lib/relay}/**/*.ts")).toThrow("No file matches");
  });
});

describe("roles", () => {
  // made-up folders: a role moving from one folder to another, a package declared before its move, nested roles
  const roles = rolesOf({ host: ["apps/host", "server"], web: "apps/web", site: "apps/web/site", hc: "packages/hc", docs: "docs" });

  it("reads a role as one folder or a list, and refuses a role with no folder and a folder of two roles", () => {
    expect([...roles]).toEqual([["apps/host", ["apps/host", "server"]], ["apps/web", ["apps/web"]], ["apps/web/site", ["apps/web/site"]], ["packages/hc", ["packages/hc"]], ["docs", ["docs"]]]);
    expect(() => rolesOf({ host: [] })).toThrow("host in ratchets/roots.json names no folder");
    expect(() => rolesOf({ host: ["apps/host", "server"], tools: "server" })).toThrow("gives server to two roles");
  });

  it("tells the role a path is in by its deepest folder, a folder after the first included", () => {
    expect(["apps/host/herdr-core/a.ts", "apps/host", "apps/web/site/x.ts", "apps/web/lib/x.ts", "apps/webby/x.ts", "serverless/x.ts"].map((path) => roleOf(path, roles)))
      .toEqual(["apps/host", "apps/host", "apps/web/site", "apps/web", undefined, undefined]);
  });

  it("finds a file in whichever folder of its role holds it, before a move and after", () => withTempDir("ovis-within-", (root) => {
    const place = (...paths: string[]) => {
      for (const path of paths) {
        mkdirSync(join(root, dirname(path)), { recursive: true });
        writeFileSync(join(root, path), "");
      }
    };
    const table = rolesOf({ shared: ["shared", "packages/protocol", "packages/crypto"] });
    place("shared/protocol.ts", "shared/vendor/paseo-e2ee/e2ee.ts");
    expect([within("shared", "protocol.ts", table, root), within("shared", "vendor/paseo-e2ee", table, root)]).toEqual(["shared/protocol.ts", "shared/vendor/paseo-e2ee"]);
    rmSync(join(root, "shared"), { recursive: true });
    place("packages/protocol/protocol.ts", "packages/crypto/vendor/paseo-e2ee/e2ee.ts");
    expect([within("shared", "protocol.ts", table, root), within("shared", "vendor/paseo-e2ee", table, root)]).toEqual(["packages/protocol/protocol.ts", "packages/crypto/vendor/paseo-e2ee"]);
    expect(() => within("shared", "gone.ts", table, root)).toThrow("gone.ts is in no folder of the role shared");
    place("shared/protocol.ts");
    expect(() => within("shared", "protocol.ts", table, root)).toThrow("more than one folder (shared/protocol.ts, packages/protocol/protocol.ts)");
  }));

  it("lists the files of every folder of a role, passes over a folder that is not there, and refuses a scope with no file", () => withTempDir("ovis-roles-", (root) => {
    for (const file of ["apps/host/index.ts", "server/herdr-core/snapshot.ts", "apps/web/main.tsx", "docs/guide.md"]) {
      mkdirSync(join(root, dirname(file)), { recursive: true });
      writeFileSync(join(root, file), "");
    }
    expect(under(["apps/host"], "**/*.ts", roles, root)).toEqual(["apps/host/index.ts", "server/herdr-core/snapshot.ts"]);
    // packages/hc is not there yet: the scope reads the folders that are
    expect(under(["apps/web", "packages/hc"], "**/*.{ts,tsx}", roles, root)).toEqual(["apps/web/main.tsx"]);
    // docs/ is there and holds none, which the other folder of the scope makes up for
    expect(under(["apps/host", "docs"], "**/*.ts", roles, root)).toEqual(["apps/host/index.ts", "server/herdr-core/snapshot.ts"]);
    expect(() => under(["packages/hc"], "**/*.ts", roles, root)).toThrow("No file matches **/*.ts in a folder of packages/hc that is there (none)");
    expect(() => under(["docs"], "**/*.ts", roles, root)).toThrow("No file matches **/*.ts in a folder of docs that is there (docs)");
    expect(() => under(["server"], "**/*.ts", roles, root)).toThrow("server is the home of no role");
  }));

  it("lists a role's own files, leaving a nested role's to it unless that role is named too", () => withTempDir("ovis-own-", (root) => {
    for (const file of ["apps/web/main.tsx", "apps/web/site/page.tsx", "server/index.ts"]) {
      mkdirSync(join(root, dirname(file)), { recursive: true });
      writeFileSync(join(root, file), "");
    }
    expect(ofRoles(["apps/web"], "**/*.tsx", roles, root)).toEqual(["apps/web/main.tsx"]);
    expect(ofRoles(["apps/web", "apps/web/site", "apps/host"], "**/*.{ts,tsx}", roles, root)).toEqual(["apps/web/main.tsx", "apps/web/site/page.tsx", "server/index.ts"]);
  }));
});
