import { describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as modelCatalog from "../common/model-catalog.ts";
import { claudeUsageKey } from "./claude-usage-key.ts";

describe("the usage key of a Claude config directory", () => {
  it("names the account its .claude.json is signed in as: the home's for ~/.claude, the directory's own for any other", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-usage-key-"));
    try {
      mkdirSync(join(root, ".claude"));
      mkdirSync(join(root, ".claude-team2"));
      writeFileSync(join(root, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-home", emailAddress: "h@x" } }));
      writeFileSync(join(root, ".claude-team2", ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-1", emailAddress: "a@x" } }));
      expect(claudeUsageKey(join(root, ".claude-team2"))).toBe("claude:u-1");
      expect(claudeUsageKey(join(root, ".claude"))).toBe("claude:u-home");
      // CLAUDE_CONFIG_DIR=~/.claude reads ~/.claude/.claude.json: the same account agrees, another one cannot be told apart
      writeFileSync(join(root, ".claude", ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-home" } }));
      expect(claudeUsageKey(join(root, ".claude"))).toBe("claude:u-home");
      writeFileSync(join(root, ".claude", ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-named", emailAddress: "n@x" } }));
      expect(claudeUsageKey(join(root, ".claude"))).toBeNull();
      // read again once the file changes
      writeFileSync(join(root, ".claude-team2", ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-22", emailAddress: "b@x" } }));
      expect(claudeUsageKey(join(root, ".claude-team2"))).toBe("claude:u-22");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads the account file of another home's ~/.claude beside it, not inside it", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-usage-key-"));
    try {
      mkdirSync(join(root, "other", ".claude"), { recursive: true });
      writeFileSync(join(root, "other", ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-other" } }));
      expect(claudeUsageKey(join(root, "other", ".claude"))).toBe("claude:u-other");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads a file again when one of the same size and mtime replaces it", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-usage-key-"));
    try {
      const dir = join(root, ".claude-x");
      const config = join(dir, ".claude.json");
      const at = new Date("2026-01-01T00:00:00Z");
      mkdirSync(dir);
      writeFileSync(config, JSON.stringify({ oauthAccount: { accountUuid: "u-1" } }));
      utimesSync(config, at, at);
      expect(claudeUsageKey(dir)).toBe("claude:u-1");
      writeFileSync(`${config}.next`, JSON.stringify({ oauthAccount: { accountUuid: "u-2" } }));
      utimesSync(`${config}.next`, at, at);
      renameSync(`${config}.next`, config);
      expect(claudeUsageKey(dir)).toBe("claude:u-2");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not remember a read that failed", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-usage-key-"));
    try {
      const dir = join(root, ".claude-x");
      mkdirSync(dir);
      writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-1" } }));
      {
        using _read = spyOn(modelCatalog, "readModelCatalogText").mockReturnValue(null);
        expect(claudeUsageKey(dir)).toBeNull();
      }
      expect(claudeUsageKey(dir)).toBe("claude:u-1");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("names no account where only one of a ~/.claude's two files cannot be told, or its own is signed out", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-usage-key-"));
    try {
      const dir = join(root, ".claude");
      const inner = join(dir, ".claude.json");
      mkdirSync(dir);
      writeFileSync(join(root, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-outer" } }));
      writeFileSync(inner, JSON.stringify({ oauthAccount: { accountUuid: "u-inner" } }));
      for (const failing of [inner, join(root, ".claude.json")]) {
        const read = modelCatalog.readModelCatalogText;
        using _read = spyOn(modelCatalog, "readModelCatalogText").mockImplementation((path, max) => path === failing ? null : read(path, max));
        expect(claudeUsageKey(dir)).toBeNull();
      }
      writeFileSync(inner, "{ torn");
      expect(claudeUsageKey(dir)).toBeNull();
      writeFileSync(inner, JSON.stringify({}));
      expect(claudeUsageKey(dir)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("is null when the file is missing, not JSON, or names no account by an id", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-usage-key-"));
    try {
      mkdirSync(join(root, ".claude-x"));
      expect(claudeUsageKey(join(root, ".claude-x"))).toBeNull();
      writeFileSync(join(root, ".claude-x", ".claude.json"), "{ not json");
      expect(claudeUsageKey(join(root, ".claude-x"))).toBeNull();
      writeFileSync(join(root, ".claude-x", ".claude.json"), JSON.stringify({ oauthAccount: {} }));
      expect(claudeUsageKey(join(root, ".claude-x"))).toBeNull();
      for (const accountUuid of ["me@example.com", "/home/me/.claude", "C:\\Users\\me", `sk-ant-oat01-${"x".repeat(95)}`]) {
        writeFileSync(join(root, ".claude-x", ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid } }));
        expect(claudeUsageKey(join(root, ".claude-x"))).toBeNull();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("takes no older account from around a ~/.claude that is signed out inside, in the server's own home too", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-usage-key-"));
    const home = process.env["HOME"];
    try {
      const dir = join(root, ".claude");
      mkdirSync(dir);
      process.env["HOME"] = root;
      writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-inside" } }));
      expect(claudeUsageKey(dir)).toBe("claude:u-inside");
      writeFileSync(join(root, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-older" } }));
      writeFileSync(join(dir, ".claude.json"), JSON.stringify({ numStartups: 3 }));
      expect(claudeUsageKey(dir)).toBeNull();
    } finally {
      if (home === undefined) delete process.env["HOME"]; else process.env["HOME"] = home;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads one that is no JSON or too large once, until it changes, and keeps no more than its last files", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-usage-key-"));
    try {
      const config = join(root, ".claude.json");
      using read = spyOn(modelCatalog, "readModelCatalogText");
      for (const text of ["{ torn", " ".repeat(1024 * 1024 + 1)]) {
        writeFileSync(config, text);
        read.mockClear();
        for (let i = 0; i < 3; i++) expect(claudeUsageKey(root)).toBeNull();
        expect(read).toHaveBeenCalledTimes(1);
      }
      writeFileSync(config, JSON.stringify({ oauthAccount: { accountUuid: "u-1" } }));
      expect(claudeUsageKey(root)).toBe("claude:u-1");
      for (let i = 0; i < 64; i++) {
        mkdirSync(join(root, `other-${i}`));
        writeFileSync(join(root, `other-${i}`, ".claude.json"), "{}");
        claudeUsageKey(join(root, `other-${i}`));
      }
      read.mockClear();
      expect(claudeUsageKey(root)).toBe("claude:u-1");
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
