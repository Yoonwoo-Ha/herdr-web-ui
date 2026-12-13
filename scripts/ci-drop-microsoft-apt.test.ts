import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const script = join(root, "scripts/ci-drop-microsoft-apt.sh");

function runScript(env: Record<string, string | undefined>) {
  return Bun.spawnSync(["bash", script], {
    cwd: root,
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: process.env["HOME"] ?? "",
      ...env,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
}

describe("scripts/ci-drop-microsoft-apt.sh", () => {
  it("leaves self-hosted runners and local environments untouched", () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-apt-ms-self-hosted-"));
    try {
      writeFileSync(
        join(dir, "microsoft-prod.list"),
        "deb [arch=amd64 signed-by=/usr/share/keyrings/microsoft-prod.gpg] https://packages.microsoft.com/ubuntu/24.04/prod noble main\n",
      );
      writeFileSync(
        join(dir, "azure-cli.sources"),
        "Types: deb\nURIs: https://packages.microsoft.com/repos/azure-cli/\nSuites: noble\nComponents: main\n",
      );

      for (const runnerEnv of ["self-hosted", "", undefined]) {
        const result = runScript({
          ...(runnerEnv === undefined ? {} : { RUNNER_ENVIRONMENT: runnerEnv }),
          CI_APT_SOURCES_DIR: dir,
        });
        expect(result.exitCode).toBe(0);
        expect(result.stdout.toString()).toBe("");
        expect(result.stderr.toString()).toBe("");
        expect(existsSync(join(dir, "microsoft-prod.list"))).toBe(true);
        expect(existsSync(join(dir, "azure-cli.sources"))).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("removes microsoft-prod.list and Microsoft-only .list/.sources on GitHub-hosted runners without touching other sources", () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-apt-ms-hosted-"));
    try {
      writeFileSync(
        join(dir, "microsoft-prod.list"),
        "deb [arch=amd64,arm64,armhf signed-by=/usr/share/keyrings/microsoft-prod.gpg] https://packages.microsoft.com/ubuntu/24.04/prod noble main\n",
      );
      writeFileSync(
        join(dir, "azure-cli.list"),
        "# Microsoft Azure CLI\ndeb [arch=amd64] https://packages.microsoft.com/repos/azure-cli/ noble main\n",
      );
      writeFileSync(
        join(dir, "edge.sources"),
        [
          "# deb822 Microsoft repo",
          "Types: deb",
          "URIs:",
          "  https://packages.microsoft.com/repos/edge",
          "Suites: stable",
          "Components: main",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "ubuntu.sources"),
        "Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: noble noble-updates\nComponents: main universe\n",
      );
      writeFileSync(
        join(dir, "github-cli.list"),
        "deb [arch=amd64 signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main\n",
      );
      writeFileSync(
        join(dir, "comment-only.list"),
        "# https://packages.microsoft.com/ubuntu/24.04/prod\ndeb https://example.com/apt noble main\n",
      );
      writeFileSync(
        join(dir, "lookalike.list"),
        "deb https://packages.microsoft.com.example.com/ubuntu noble main\n",
      );
      writeFileSync(
        join(dir, "mixed.list"),
        "deb https://packages.microsoft.com/ubuntu/24.04/prod noble main\ndeb http://archive.ubuntu.com/ubuntu noble main\n",
      );
      writeFileSync(
        join(dir, "mixed.sources"),
        "Types: deb\nURIs: https://packages.microsoft.com/ubuntu/24.04/prod http://archive.ubuntu.com/ubuntu/\nSuites: noble\nComponents: main\n",
      );

      const result = runScript({
        RUNNER_ENVIRONMENT: "github-hosted",
        CI_APT_SOURCES_DIR: dir,
      });

      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).toBe("");
      const stderrLines = result.stderr.toString().trim().split("\n");
      expect(stderrLines).toHaveLength(1);
      expect(stderrLines[0]).toContain("[setup] Removed Microsoft apt sources:");
      expect(stderrLines[0]).toContain(join(dir, "microsoft-prod.list"));
      expect(stderrLines[0]).toContain(join(dir, "azure-cli.list"));
      expect(stderrLines[0]).toContain(join(dir, "edge.sources"));

      expect(existsSync(join(dir, "microsoft-prod.list"))).toBe(false);
      expect(existsSync(join(dir, "azure-cli.list"))).toBe(false);
      expect(existsSync(join(dir, "edge.sources"))).toBe(false);

      for (const kept of [
        "ubuntu.sources",
        "github-cli.list",
        "comment-only.list",
        "lookalike.list",
        "mixed.list",
        "mixed.sources",
      ]) {
        expect(existsSync(join(dir, kept)), kept).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("removes a dangling microsoft-prod.list symlink and skips missing files quietly", () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-apt-ms-missing-"));
    try {
      symlinkSync("/nonexistent/microsoft-prod.list", join(dir, "microsoft-prod.list"));
      const first = runScript({
        RUNNER_ENVIRONMENT: "github-hosted",
        CI_APT_SOURCES_DIR: dir,
      });
      expect(first.exitCode).toBe(0);
      expect(first.stdout.toString()).toBe("");
      expect(first.stderr.toString().trim()).toBe(
        `[setup] Removed Microsoft apt sources: ${join(dir, "microsoft-prod.list")}`,
      );

      const second = runScript({
        RUNNER_ENVIRONMENT: "github-hosted",
        CI_APT_SOURCES_DIR: dir,
      });
      expect(second.exitCode).toBe(0);
      expect(second.stdout.toString()).toBe("");
      expect(second.stderr.toString().trim()).toBe("[setup] Removed Microsoft apt sources: none");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is wired before every hosted apt invocation in CI scripts and workflows", () => {
    const files = [
      "scripts/ci-chromium.sh",
      "scripts/ci-ssh-checks.sh",
      ".github/workflows/ci.yml",
      ".github/workflows/first-run.yml",
      ".github/workflows/image-text.yml",
    ];
    for (const rel of files) {
      const content = readFileSync(join(root, rel), "utf8");
      expect(content, rel).toContain("bash scripts/ci-drop-microsoft-apt.sh");
    }
  });
});
