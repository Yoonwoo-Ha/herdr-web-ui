import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, existsSync, linkSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as exchange from "../../platform/exchange-files.ts";
import { ensureCodexThreadIdOnce } from "./codex-statusline-setup.ts";

describe.skipIf(process.platform === "win32")("Codex status line on first Ovis launch", () => {
  let root: string;
  let config: string;
  const read = () => readFileSync(config, "utf8");
  const defaults = ["model-with-reasoning", "current-dir", "thread-name", "thread-id"];

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "ovis-codex-status-")));
    config = join(root, "config.toml");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("creates a private default config in a new Codex home and honors later removal", () => {
    const home = join(root, ".codex");
    config = join(home, "config.toml");
    ensureCodexThreadIdOnce(home);
    expect(Bun.TOML.parse(read())).toEqual({ tui: { status_line: defaults } });
    expect(lstatSync(config).mode & 0o777).toBe(0o600);
    expect(lstatSync(join(home, ".ovis-thread-id-v1")).mode & 0o777).toBe(0o600);
    writeFileSync(config, "[tui]\nstatus_line = ['current-dir']\n");
    ensureCodexThreadIdOnce(home);
    expect(read()).toBe("[tui]\nstatus_line = ['current-dir']\n");
  });

  it.each(["# my config\n[projects.test]\ntrust_level = 'trusted'\n", "[tui] # keep\r\nanimations = false\r\n", "tui.animations = false\n"])(
    "keeps Codex defaults and unrelated values in %j", (original) => {
      writeFileSync(config, original);
      ensureCodexThreadIdOnce(root);
      const before = Bun.TOML.parse(original) as { tui?: object };
      expect(Bun.TOML.parse(read())).toEqual({ ...before, tui: { ...before.tui, status_line: defaults } });
      for (const line of original.trimEnd().split("\n")) expect(read()).toContain(line);
      if (original.includes("\r\n")) expect(read().replaceAll("\r\n", "")).not.toContain("\n");
    },
  );

  it.each([
    "[tui]\nstatus_line = ['model-name', \"context-remaining\"]  # mine\n",
    "tui.status_line = [\n  'model-name', # ] a bracket\n  'context-remaining',\n]\n",
    "tui.status_line = [\n  'model-name',\n  'context-remaining' # last\n]\n",
  ])("appends one ID while keeping items, comments, file mode and later edits in %j", (original) => {
    writeFileSync(config, original);
    chmodSync(config, 0o640);
    ensureCodexThreadIdOnce(root);
    const edited = read();
    expect(Bun.TOML.parse(edited)).toEqual({ tui: { status_line: ["model-name", "context-remaining", "thread-id"] } });
    expect(edited).toContain(original.match(/#.*/)![0]!);
    expect(edited).toContain("'model-name'");
    expect(lstatSync(config).mode & 0o777).toBe(0o640);
    expect(fs.readdirSync(root).sort()).toEqual([".ovis-thread-id-v1", "config.toml"]);
    ensureCodexThreadIdOnce(root);
    expect(read()).toBe(edited);
    writeFileSync(config, original);
    ensureCodexThreadIdOnce(root);
    expect(read()).toBe(original);
  });

  it.each([
    "[tui]\nstatus_line = ['thread-id']",
    "[tui]\nstatus_line = []",
    "[tui]\nstatus_line_provider = { server = 'custom', tool = 'custom' }",
    "[tui]\nstatus_line = [42]",
    "[tui]\nstatus_line = 'bad'",
    "[tui\n",
  ])("keeps an existing choice or invalid setting unchanged in %j", (original) => {
    writeFileSync(config, original);
    ensureCodexThreadIdOnce(root);
    expect(read()).toBe(original);
    if (original.includes("thread-id")) {
      writeFileSync(config, "[tui]\nanimations = true");
      ensureCodexThreadIdOnce(root);
      expect(read()).toBe("[tui]\nanimations = true");
    }
  });

  it.each([true, false])("keeps a concurrent user save when the file previously existed = %s", (existing) => {
    if (existing) writeFileSync(config, "model = 'first'");
    const save = spyOn(fs, "fsyncSync").mockImplementationOnce(() => writeFileSync(config, "model = 'saved'"));
    try { ensureCodexThreadIdOnce(root); } finally { save.mockRestore(); }
    expect(read()).toBe("model = 'saved'");
  });

  it("preserves a save between the last read and the exchange, without undoing a subsequent save", () => {
    writeFileSync(config, "model = 'original'");
    const incoming = join(root, "editor.tmp");
    writeFileSync(incoming, "model = 'concurrent'");
    const publish = exchange.exchangeFiles;
    const race = spyOn(exchange, "exchangeFiles").mockImplementationOnce((left, right) => {
      fs.renameSync(incoming, config);
      publish(left, right);
      writeFileSync(config, "model = 'subsequent'");
    });
    try { ensureCodexThreadIdOnce(root); } finally { race.mockRestore(); }
    expect(read()).toBe("model = 'subsequent'");
    const backups = fs.readdirSync(root).filter(name => name.startsWith(".ovis-config-"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(root, backups[0]!), "utf8")).toBe("model = 'concurrent'");
  });

  it.each(["fsyncSync", "exchangeFiles"] as const)("retries on the next launch after %s fails", (operation) => {
    const original = "[tui]\nstatus_line = ['model-name']";
    writeFileSync(config, original);
    const fail = () => { throw new Error("no space left"); };
    const failed = operation === "fsyncSync" ? spyOn(fs, operation).mockImplementationOnce(fail) : spyOn(exchange, operation).mockImplementationOnce(fail);
    try { ensureCodexThreadIdOnce(root); } finally { failed.mockRestore(); }
    expect(read()).toBe(original);
    expect(fs.readdirSync(root)).toEqual(["config.toml"]);
    ensureCodexThreadIdOnce(root);
    expect(Bun.TOML.parse(read())).toEqual({ tui: { status_line: ["model-name", "thread-id"] } });
  });

  it("does not change a lookalike key in a multiline string", () => {
    const quoted = 'instructions = """\n[tui]\nstatus_line = ["other"]\n"""\n';
    writeFileSync(config, quoted);
    ensureCodexThreadIdOnce(root);
    expect(read()).toContain(quoted);
  });

  it.each(["symlink", "hardlink", "read-only", "oversized", "invalid utf8", "home symlink"])("refuses an unsafe config (%s)", (kind) => {
    const target = join(root, "target");
    writeFileSync(target, "model = 'test'");
    if (kind === "symlink") symlinkSync(target, config);
    else if (kind === "hardlink") linkSync(target, config);
    else if (kind === "oversized") writeFileSync(config, "#" + " ".repeat(256 * 1024));
    else if (kind === "invalid utf8") writeFileSync(config, Buffer.from([35, 255]));
    else if (kind === "home symlink") {
      const link = join(root, "link");
      symlinkSync(root, link);
      ensureCodexThreadIdOnce(link);
      expect(existsSync(config)).toBe(false);
      return;
    } else {
      writeFileSync(config, "model = 'test'");
      chmodSync(config, 0o400);
    }
    const before = readFileSync(config);
    const inode = lstatSync(config).ino;
    ensureCodexThreadIdOnce(root);
    expect(readFileSync(config)).toEqual(before);
    expect(lstatSync(config).ino).toBe(inode);
    expect(readFileSync(target, "utf8")).toBe("model = 'test'");
  });
});
