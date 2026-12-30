import type { CommandTest } from "./agent-catalog.ts";

export const COMMAND_TESTS: Readonly<Record<string, readonly CommandTest[]>> = {
  "linux|curl -fsSL https://cli.devin.ai/install.sh | bash": [
    {
      on: "2026-10-29",
      where: "docker ubuntu:24.04 x64; curl, git, tar, unzip; no Node; normal user",
      result: "ok",
      note: "3000.11.228; the installer exits 1 after its sign-in finds no browser"
    }
  ],
  "macos|curl -fsSL https://cli.devin.ai/install.sh | bash": [
    {
      on: "2026-10-29",
      where: "macOS 27 arm64 (test Mac); no Node or Homebrew; a throwaway HOME",
      result: "ok",
      note: "3000.11.228; the installer exits 1 after its sign-in finds no browser"
    }
  ],
  "linux|curl -fsSL https://raw.githubusercontent.com/Yeachan-Heo/gajae-code/v0.15.3/scripts/install.sh -o gjc-install.sh && sh gjc-install.sh": [
    {
      on: "2026-10-29",
      where: "docker ubuntu:24.04 x64; curl, git, tar, unzip; no Node; normal user",
      result: "ok",
      note: "0.19.0"
    }
  ],
  "macos|curl -fsSL https://raw.githubusercontent.com/Yeachan-Heo/gajae-code/v0.15.3/scripts/install.sh -o gjc-install.sh && sh gjc-install.sh": [
    {
      on: "2026-10-29",
      where: "macOS 27 arm64 (test Mac); no Node or Homebrew; a throwaway HOME",
      result: "ok",
      note: "0.19.0"
    }
  ],
  "windows|irm https://claude.ai/install.ps1 | iex": [
    {
      on: "2026-10-29",
      where: "Windows 11 VM; elevated; Windows PowerShell 5.1; no Node",
      result: "ok",
      note: "2.1.312, in %USERPROFILE%\\.local\\bin, which it does not add to PATH"
    }
  ],
  "windows|powershell -ExecutionPolicy ByPass -c \"irm https://chatgpt.com/codex/install.ps1 | iex\"": [
    {
      on: "2026-10-29",
      where: "Windows 11 VM; elevated; Windows PowerShell 5.1; no Node",
      result: "ok",
      note: "0.165.0"
    }
  ],
  "windows|irm https://x.ai/cli/install.ps1 | iex": [
    {
      on: "2026-10-29",
      where: "Windows 11 VM; elevated; Windows PowerShell 5.1; no Node",
      result: "ok",
      note: "1.0.70"
    }
  ],
  "windows|irm https://antigravity.google/cli/install.ps1 | iex": [
    {
      on: "2026-10-29",
      where: "Windows 11 VM; elevated; Windows PowerShell 5.1; no Node",
      result: "ok",
      note: "1.4.10"
    }
  ],
  "windows|powershell -c \"irm https://pi.dev/install.ps1 | iex\"": [
    {
      on: "2026-10-29",
      where: "Windows 11 VM; elevated; Windows PowerShell 5.1; no Node",
      result: "failed",
      note: "no terminal and no Node: it waits at its question whether to install Node"
    }
  ],
  "windows|irm https://omp.sh/install.ps1 | iex": [
    {
      on: "2026-10-29",
      where: "Windows 11 VM; elevated; Windows PowerShell 5.1; no Node",
      result: "failed",
      note: "an older Bun (1.4.2) on PATH: it asks for Bun 1.4.4 or later"
    }
  ],
  "windows|irm https://get.omo.dev/install.ps1 | iex": [
    {
      on: "2026-10-29",
      where: "Windows 11 VM; elevated; Windows PowerShell 5.1; no Node",
      result: "failed",
      note: "refuses an elevated shell, as its docs say"
    }
  ],
  "linux|curl -fsSL https://claude.ai/install.sh | bash": [
    {
      on: "2026-10-29",
      where: "docker ubuntu:24.04 x64; curl, git, tar, unzip; no Node; normal user",
      result: "ok",
      note: "2.1.312"
    }
  ],
  "macos|curl -fsSL https://claude.ai/install.sh | bash": [
    {
      on: "2026-10-29",
      where: "macOS 27 arm64 (test Mac); no Node or Homebrew; a throwaway HOME",
      result: "ok",
      note: "2.1.312"
    }
  ],
  "linux|curl -fsSL https://chatgpt.com/codex/install.sh | sh": [
    {
      on: "2026-10-29",
      where: "docker ubuntu:24.04 x64; curl, git, tar, unzip; no Node; normal user",
      result: "ok",
      note: "0.165.0"
    }
  ],
  "macos|curl -fsSL https://chatgpt.com/codex/install.sh | sh": [
    {
      on: "2026-10-29",
      where: "macOS 27 arm64 (test Mac); no Node or Homebrew; a throwaway HOME",
      result: "ok",
      note: "0.165.0"
    }
  ],
  "linux|npm install -g @openai/codex": [
    {
      on: "2026-10-29",
      where: "docker node:24-bookworm-slim x64; Node 24, npm; no Python or build tools",
      result: "ok",
      note: "0.165.0"
    }
  ],
  "linux|curl -fsSL https://opencode.ai/v2/install | bash": [
    {
      on: "2026-10-29",
      where: "docker ubuntu:24.04 x64; curl, git, tar, unzip; no Node; normal user",
      result: "ok",
      note: "2.2.0"
    }
  ],
  "macos|curl -fsSL https://opencode.ai/v2/install | bash": [
    {
      on: "2026-10-29",
      where: "macOS 27 arm64 (test Mac); no Node or Homebrew; a throwaway HOME",
      result: "ok",
      note: "2.2.0"
    }
  ],
  "linux|npm i -g @opencode/cli@latest": [
    {
      on: "2026-10-29",
      where: "docker node:24-bookworm-slim x64; Node 24, npm; no Python or build tools",
      result: "ok",
      note: "2.2.0"
    }
  ],
  "linux|curl -fsSL https://x.ai/cli/install.sh | bash": [
    {
      on: "2026-10-29",
      where: "docker ubuntu:24.04 x64; curl, git, tar, unzip; no Node; normal user",
      result: "ok",
      note: "1.0.70"
    }
  ],
  "macos|curl -fsSL https://x.ai/cli/install.sh | bash": [
    {
      on: "2026-10-29",
      where: "macOS 27 arm64 (test Mac); no Node or Homebrew; a throwaway HOME",
      result: "ok",
      note: "1.0.70"
    }
  ],
  "linux|curl -fsSL https://antigravity.google/cli/install.sh | bash": [
    {
      on: "2026-10-29",
      where: "docker ubuntu:24.04 x64; curl, git, tar, unzip; no Node; normal user",
      result: "ok",
      note: "1.4.10"
    }
  ],
  "macos|curl -fsSL https://antigravity.google/cli/install.sh | bash": [
    {
      on: "2026-10-29",
      where: "macOS 27 arm64 (test Mac); no Node or Homebrew; a throwaway HOME",
      result: "ok",
      note: "1.4.10"
    }
  ],
  "linux|curl -fsSL https://omp.sh/install | sh": [
    {
      on: "2026-10-29",
      where: "docker ubuntu:24.04 x64; curl, git, tar, unzip; no Node; normal user",
      result: "ok",
      note: "18.13.3"
    }
  ],
  "macos|curl -fsSL https://omp.sh/install | sh": [
    {
      on: "2026-10-29",
      where: "macOS 27 arm64 (test Mac); no Node or Homebrew; a throwaway HOME",
      result: "ok",
      note: "18.13.3"
    }
  ],
  "linux|curl -fsSL https://get.omo.dev/install.sh | bash": [
    {
      on: "2026-10-29",
      where: "docker ubuntu:24.04 x64; curl, git, tar, unzip; no Node; normal user",
      result: "ok",
      note: "5.1.51"
    }
  ],
  "macos|curl -fsSL https://get.omo.dev/install.sh | bash": [
    {
      on: "2026-10-29",
      where: "macOS 27 arm64 (test Mac); no Node or Homebrew; a throwaway HOME",
      result: "ok",
      note: "5.1.51"
    }
  ],
  "linux|curl -fsSL https://pi.dev/install.sh | sh": [
    {
      on: "2026-10-29",
      where: "docker ubuntu:24.04 x64; curl, git, tar, unzip; no Node; normal user",
      result: "failed",
      note: "no terminal and no Node: it stops and asks for Node.js 22.19 first"
    },
    {
      on: "2026-10-29",
      where: "docker node:24-bookworm-slim x64; Node 24",
      result: "ok",
      note: "1.4.0, in ~/.pi/agent/bin, not on PATH until a new shell"
    }
  ],
  "macos|curl -fsSL https://pi.dev/install.sh | sh": [
    {
      on: "2026-10-29",
      where: "macOS 27 arm64 (test Mac); no Node or Homebrew; a throwaway HOME",
      result: "failed",
      note: "no terminal and no Node: it stops and asks for Node.js 22.19 first"
    }
  ],
  "linux|npm install -g @letta-ai/letta-code": [
    {
      on: "2026-10-29",
      where: "docker node:24-bookworm-slim x64; Node 24, npm; no Python or build tools",
      result: "failed",
      note: "node-pty has no Linux prebuild; node-gyp finds no Python"
    }
  ],
  "linux|uv tool install letta": [
    {
      on: "2026-10-29",
      where: "docker ubuntu:24.04 x64; uv from astral.sh; normal user",
      result: "ok",
      note: "0.34.12 (npm has 0.34.23)"
    }
  ],
  "linux|curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash": [
    {
      on: "2026-10-29",
      where: "docker ubuntu:24.04 x64; curl, git, tar, unzip; no Node; normal user",
      result: "failed",
      note: "the Node it downloads needs libatomic1, which it can only add with sudo"
    }
  ],
  "macos|curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash": [
    {
      on: "2026-10-29",
      where: "macOS 27 arm64 (test Mac); no Node or Homebrew; a throwaway HOME",
      result: "ok",
      note: "0.22.5"
    }
  ],
  "linux|npm install -g @deepseek-ai/dsh @deepseek-harness-tui/dsh-tui": [
    {
      on: "2026-11-01",
      where: "docker node:24-bookworm-slim x64; Node 24, npm; no Python, build tools or pnpm",
      result: "ok",
      note: "dsh 0.2.1-rc.5, dsh-tui 0.17.0; its first start needs pnpm, and on a fresh dsh home dsh refuses that dsh-tui until allow-version --accept-risk (checked on Linux 2026-11-01)"
    }
  ]
};
