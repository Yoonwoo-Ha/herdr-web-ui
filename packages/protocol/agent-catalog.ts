/**
 * The agents Ovis can install for a user: every supported coding agent and the always-on
 * assistants, each with the vendor's own install command per platform, copied from the vendor's
 * current docs (`sources`, with the date they were read), what the command needs on the PC, how to
 * tell it is installed, and how it is signed in to afterwards.
 *
 * Only a vendor's own command is listed: its own installer script on its own HTTPS address
 * (`url_prefixes`), or its own package (`packages`). packages/protocol/agent-catalog.test.ts holds every
 * command to both lists; a command that fetches anything else, or a package of another name,
 * fails it. A platform without an official command has none, and `no_install` says why.
 */
import type { UsageProviderId } from "./usage.ts";
import { CATALOG_ENTRIES } from "./agent-catalog-entries.ts";
import { COMMAND_TESTS } from "./agent-catalog-command-tests.ts";

export type CatalogPlatform = "macos" | "linux" | "windows";
export const CATALOG_PLATFORMS: readonly CatalogPlatform[] = ["macos", "linux", "windows"];

/** The shell a command is typed into: POSIX sh/bash, PowerShell, or Windows' cmd.exe. */
export type InstallShell = "posix" | "powershell" | "cmd";

/** A program a command needs before it runs, and the oldest version that works where the vendor names one. */
export interface InstallRequirement {
  tool: "curl" | "bash" | "sh" | "tar" | "git" | "node" | "npm" | "brew" | "winget" | "uv" | "pipx" | "python" | "make" | "c++" | "powershell";
  min?: string;
}

/** A clean-PC run of a command: where, when, and whether the agent then answered its version flag. */
export interface CommandTest {
  /** YYYY-MM-DD */
  on: string;
  /** the clean PC, e.g. "docker ubuntu:24.04 x64, no Node" */
  where: string;
  result: "ok" | "failed";
  note?: string;
}

export interface InstallMethod {
  shell: InstallShell;
  /** the command as the vendor prints it (steps the vendor lists one after another are joined with && or ;) */
  command: string;
  requires: readonly InstallRequirement[];
  /** whether it may ask for administrator rights or sudo, on any official path (a missing prerequisite included) */
  admin: boolean;
  /** what goes wrong on a clean PC, in plain words, and what to do instead */
  known_issues: readonly string[];
  tested: readonly CommandTest[];
}

/** One platform's official command, then the vendor's other official ones. */
export interface PlatformInstall {
  primary: InstallMethod;
  alternatives: readonly InstallMethod[];
}

export interface CatalogSource {
  url: string;
  /** when the page was read, YYYY-MM-DD */
  checked: string;
}

export interface AgentCatalogEntry {
  /** the agent kind, as herdr and SUPPORTED_AGENT_KINDS name it */
  id: string;
  name: string;
  vendor: string;
  /** a coding agent run in a pane, or an assistant that keeps running and answers from a messenger */
  kind: "harness" | "assistant";
  /** one line, plain words */
  description: string;
  install: Readonly<Record<CatalogPlatform, PlatformInstall | null>>;
  /** why a platform has no command; one line for each platform whose install is null */
  no_install: Readonly<Partial<Record<CatalogPlatform, string>>>;
  /** every URL a command fetches starts with one of these */
  url_prefixes: readonly string[];
  /** every package a command installs, as manager:name (npm:@openai/codex, brew:codex, winget:Anthropic.ClaudeCode) */
  packages: readonly string[];
  sources: readonly CatalogSource[];
  detect: {
    /** the executables that mean it is installed, in the order they are looked for */
    binaries: readonly string[];
    /**
     * other executables it needs to run, looked for the same way: while one is missing it reads as not
     * installed (DeepSeek Harness: dsh-tui found, but not the dsh launcher it starts sessions with)
     */
    needs?: readonly string[];
    version_args: readonly string[];
    /** how long its version flag may take, when longer than the detector's default (5 s) */
    version_timeout_ms?: number;
    /** platforms where finding the binary proves nothing (another program has its name), or where Ovis cannot start it, and why */
    unreliable_on?: Readonly<Partial<Record<CatalogPlatform, string>>>;
    /**
     * where the vendor's installer puts the binary, looked in when PATH has no such binary: an install
     * often adds its folder to PATH only for terminals opened afterwards. `~/` is the user's home;
     * on Windows `%NAME%/` is that environment variable (LOCALAPPDATA, USERPROFILE).
     */
    install_dirs?: Readonly<Partial<Record<CatalogPlatform, readonly string[]>>>;
  };
  /** null: it needs no sign-in */
  sign_in: {
    /** the account sign-in Ovis already runs (Settings → Agents), when it has one for this agent */
    provider: UsageProviderId | null;
    /** the agent's own sign-in command, outside its TUI */
    command: readonly string[] | null;
    /** the sign-in inside the agent, e.g. "/login" */
    in_agent: string | null;
    /** environment variables it takes a key from instead */
    api_keys: readonly string[];
    /** whether it does nothing useful before a sign-in */
    required: boolean;
  } | null;
  /** what to know once it is installed, in plain words */
  after_install: readonly string[];
  /** the oldest version Ovis's own features for this agent work with, and which feature */
  min_version: { version: string; reason: string } | null;
}

/** What GET /api/agent-catalog found for one agent on the PC it asked. */
export interface AgentInstallState {
  /** Antigravity is configured to use a Gemini API key; does not verify a credential. */
  auth_mode?: "gemini-api-key";
  /** null: this platform cannot tell (detect.unreliable_on) */
  installed: boolean | null;
  /** the binary that was found */
  binary: string | null;
  /** false: found only in the installer's folder (detect.install_dirs), not on PATH: a new terminal finds it */
  on_path: boolean | null;
  version: string | null;
  /**
   * why an installed agent has no version: its flag ran too long (timeout), succeeded without one on
   * stdout (unreadable), or did not start or exited with an error (failed: a broken install)
   */
  version_error: "timeout" | "unreadable" | "failed" | null;
  meets_min_version: boolean | null;
}

/** One catalog entry as a PC answers it: its own platform's commands only, and what it found. */
export interface AgentCatalogRow extends Omit<AgentCatalogEntry, "install" | "no_install"> {
  install: PlatformInstall | null;
  no_install: string | null;
  state: AgentInstallState;
}

/** What POST /api/agent-catalog/install or /sign-in answers: the tab it opened, and the exact text typed there. */
export interface AgentTabStarted {
  pane_id: string;
  workspace_id: string;
  command: string;
  shell: InstallShell;
}

export interface AgentCatalogResponse {
  /** null: a platform the catalog has no commands for */
  platform: CatalogPlatform | null;
  agents: AgentCatalogRow[];
  /**
   * why this PC's interactive shell PATH (zsh's .zshrc) could not be read: an agent only it puts on
   * PATH reads as not installed. Absent when it was read, and from an older server.
   */
  path_problem?: string;
  /**
   * Recent installs keyed by agent ID. Each entry lasts up to 30 minutes while its terminal is open.
   * Windows cannot confirm that a script running inside the shell has ended. Older servers, watch-only
   * devices, other machines of the core and unavailable runtimes omit this field.
   */
  installs?: Record<string, { pane_id: string; ended: boolean }>;
}

export function catalogRow({ install, no_install, ...entry }: AgentCatalogEntry, platform: CatalogPlatform | null, state: AgentInstallState): AgentCatalogRow {
  if (platform === null) return { ...entry, install: null, no_install: "Ovis has no install commands for this operating system.", state };
  return { ...entry, install: install[platform], no_install: install[platform] === null ? no_install[platform] ?? null : null, state };
}

export { agentRuns } from "./agent-names.ts";

export function catalogPlatform(platform: string): CatalogPlatform | null {
  return platform === "darwin" ? "macos" : platform === "linux" ? "linux" : platform === "win32" ? "windows" : null;
}

const VERSION = /\d+\.\d+(?:\.\d+)?/;
const REPORTED_VERSION = new RegExp(`${VERSION.source}(?:-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?`);

/** The first dotted version in what a version flag printed ("codex-cli 0.163.0", "omp/18.8.7", "2.1.311 (Claude Code)"). */
export function parseVersion(output: string, format: "numeric" | "reported" = "numeric"): string | null {
  return (format === "reported" ? REPORTED_VERSION : VERSION).exec(output)?.[0] ?? null;
}

export function meetsMinVersion(version: string, min: string): boolean {
  const have = version.split(".").map(Number);
  const need = min.split(".").map(Number);
  for (let index = 0; index < Math.max(have.length, need.length); index++) {
    const left = have[index] ?? 0;
    const right = need[index] ?? 0;
    if (left !== right) return left > right;
  }
  return true;
}

/** Every address a command names, whatever its scheme: a quote, a pipe, a semicolon or a bracket ends one. */
const URL_IN_COMMAND = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'|;)]+/gi;
/** The package managers a catalog command may install with, and the packages each install names (npm takes several at once). */
const PACKAGE_INSTALLS: readonly (readonly [string, RegExp])[] = [
  ["npm", /\bnpm[ \t]+(?:install|i)[ \t]+-g((?:[ \t]+[^\s&|;]+)+)/g],
  ["brew", /\bbrew\s+install\s+(?:--cask\s+)?(\S+)/g],
  ["winget", /\bwinget\s+install\s+(\S+)/g],
  ["uv", /\buv\s+tool\s+install\s+(\S+)/g],
  ["pipx", /\bpipx\s+install\s+(\S+)/g],
];
const npmName = (spec: string): string => spec.startsWith("@") ? `@${spec.slice(1).split("@")[0]}` : spec.split("@")[0]!;
/**
 * Every command the catalog may hold, as "platform|command", byte for byte. A command is accepted
 * only when it is in this list exactly: nothing parses shell, so nothing can be added before or
 * after it, and no version, argument or space can change. Changing or adding a command means
 * changing it here too, after reading the vendor's page.
 */
export const APPROVED_COMMANDS: ReadonlySet<string> = new Set([
  "macos|curl -fsSL https://claude.ai/install.sh | bash",
  "macos|brew install --cask claude-code",
  "linux|curl -fsSL https://claude.ai/install.sh | bash",
  "linux|brew install --cask claude-code",
  "windows|irm https://claude.ai/install.ps1 | iex",
  "windows|curl -fsSL https://claude.ai/install.cmd -o install.cmd && install.cmd && del install.cmd",
  "windows|winget install Anthropic.ClaudeCode",
  "macos|curl -fsSL https://app.factory.ai/cli | sh",
  "linux|curl -fsSL https://app.factory.ai/cli | sh",
  "windows|irm https://app.factory.ai/cli/windows | iex",
  "macos|curl -fsSL https://chatgpt.com/codex/install.sh | sh",
  "macos|npm install -g @openai/codex",
  "macos|brew install --cask codex",
  "linux|curl -fsSL https://chatgpt.com/codex/install.sh | sh",
  "linux|npm install -g @openai/codex",
  "windows|powershell -ExecutionPolicy ByPass -c \"irm https://chatgpt.com/codex/install.ps1 | iex\"",
  "windows|npm install -g @openai/codex",
  "macos|curl -fsSL https://opencode.ai/v2/install | bash",
  "macos|brew install anomalyco/tap/opencode-v2",
  "macos|npm i -g @opencode/cli@latest",
  "linux|curl -fsSL https://opencode.ai/v2/install | bash",
  "linux|brew install anomalyco/tap/opencode-v2",
  "linux|npm i -g @opencode/cli@latest",
  "windows|npm i -g @opencode/cli@latest",
  "macos|curl -fsSL https://cli.devin.ai/install.sh | bash",
  "macos|brew install --cask devin-cli",
  "linux|curl -fsSL https://cli.devin.ai/install.sh | bash",
  "windows|irm https://static.devin.ai/cli/setup.ps1 | iex",
  "macos|curl -fsSL https://x.ai/cli/install.sh | bash",
  "linux|curl -fsSL https://x.ai/cli/install.sh | bash",
  "windows|irm https://x.ai/cli/install.ps1 | iex",
  "macos|curl -fsSL https://antigravity.google/cli/install.sh | bash",
  "linux|curl -fsSL https://antigravity.google/cli/install.sh | bash",
  "windows|irm https://antigravity.google/cli/install.ps1 | iex",
  "windows|curl -fsSL https://antigravity.google/cli/install.cmd -o install.cmd && install.cmd && del install.cmd",
  "macos|npm install -g @google/gemini-cli",
  "macos|brew install gemini-cli",
  "linux|npm install -g @google/gemini-cli",
  "linux|brew install gemini-cli",
  "windows|npm install -g @google/gemini-cli",
  "macos|curl -fsSL https://omp.sh/install | sh",
  "linux|curl -fsSL https://omp.sh/install | sh",
  "windows|irm https://omp.sh/install.ps1 | iex",
  "macos|curl -fsSL https://get.omo.dev/install.sh | bash",
  "linux|curl -fsSL https://get.omo.dev/install.sh | bash",
  "windows|irm https://get.omo.dev/install.ps1 | iex",
  "macos|curl -fsSL https://raw.githubusercontent.com/Yeachan-Heo/gajae-code/v0.15.3/scripts/install.sh -o gjc-install.sh && sh gjc-install.sh",
  "linux|curl -fsSL https://raw.githubusercontent.com/Yeachan-Heo/gajae-code/v0.15.3/scripts/install.sh -o gjc-install.sh && sh gjc-install.sh",
  "windows|Invoke-WebRequest -UseBasicParsing https://raw.githubusercontent.com/Yeachan-Heo/gajae-code/v0.15.3/scripts/install.ps1 -OutFile gjc-install.ps1; powershell -File gjc-install.ps1",
  "macos|curl -fsSL https://pi.dev/install.sh | sh",
  "linux|curl -fsSL https://pi.dev/install.sh | sh",
  "windows|powershell -c \"irm https://pi.dev/install.ps1 | iex\"",
  "macos|npm install -g @letta-ai/letta-code",
  "macos|uv tool install letta",
  "macos|pipx install letta",
  "linux|npm install -g @letta-ai/letta-code",
  "linux|uv tool install letta",
  "linux|pipx install letta",
  "windows|npm install -g @letta-ai/letta-code",
  "windows|uv tool install letta",
  "macos|curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash",
  "linux|curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash",
  "windows|iex (irm https://hermes-agent.nousresearch.com/install.ps1)",
  "macos|npm install -g @deepseek-ai/dsh @deepseek-harness-tui/dsh-tui",
  "linux|npm install -g @deepseek-ai/dsh @deepseek-harness-tui/dsh-tui",
  "macos|curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash",
  "macos|npm install -g @moonshot-ai/kimi-code",
  "linux|curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash",
  "linux|npm install -g @moonshot-ai/kimi-code",
  "windows|irm https://code.kimi.com/kimi-code/install.ps1 | iex",
  "windows|npm install -g @moonshot-ai/kimi-code",
  "macos|curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash",
  "macos|npm install -g @qwen-code/qwen-code@latest",
  "macos|brew install qwen-code",
  "linux|curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash",
  "linux|npm install -g @qwen-code/qwen-code@latest",
  "linux|brew install qwen-code",
  "windows|irm https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1 | iex",
  "windows|npm install -g @qwen-code/qwen-code@latest",
  "macos|curl -fsSL https://app.primeintellect.ai/prime-agent/install.sh | sh",
  "linux|curl -fsSL https://app.primeintellect.ai/prime-agent/install.sh | sh",
  "windows|irm https://app.primeintellect.ai/prime-agent/install.ps1 | iex",
]);

/** An allowed address: HTTPS, a host, and a path on it, so a prefix can never stand for a whole host. */
const HTTPS_URL_WITH_PATH = /^https:\/\/[a-z0-9.-]+\/\S+$/;

/**
 * Why an entry's commands are not the vendor's own, one line each; none when they are. Every command
 * must be in APPROVED_COMMANDS for its platform, byte for byte. As a second, consistency check, every
 * address it names must be HTTPS under one of `url_prefixes`, every package it installs must be in
 * `packages`, and it must not use sudo. The catalog's test holds every entry to it, and the install
 * flow checks a command again before it types it.
 */
export function commandProblems(entry: AgentCatalogEntry): string[] {
  const problems: string[] = [];
  for (const prefix of entry.url_prefixes) if (!HTTPS_URL_WITH_PATH.test(prefix)) problems.push(`${entry.id}: ${prefix} is not an HTTPS address with a path`);
  for (const platform of CATALOG_PLATFORMS) {
    const install = entry.install[platform];
    if (install === null) continue;
    for (const { command } of [install.primary, ...install.alternatives]) {
      const at = (what: string) => problems.push(`${entry.id} ${platform}: ${what}: ${command}`);
      if (!APPROVED_COMMANDS.has(`${platform}|${command}`)) at("is not one of the approved commands, byte for byte");
      if (/\bsudo\b/.test(command)) at("asks for sudo");
      const urls = command.match(URL_IN_COMMAND) ?? [];
      for (const url of urls) {
        if (!url.startsWith("https://")) at(`fetches ${url}, not over HTTPS`);
        else if (!entry.url_prefixes.some((prefix) => url.startsWith(prefix))) at(`fetches ${url}, not one of the vendor's addresses`);
      }
      let installs = 0;
      for (const [manager, pattern] of PACKAGE_INSTALLS) {
        for (const match of command.matchAll(pattern)) {
          for (const spec of match[1]!.trim().split(/[ \t]+/)) {
            // a flag after the packages (--ignore-scripts, --prefix) changes what the install does
            if (spec.startsWith("-")) { at(`passes ${manager} ${spec}, which the vendor's command does not`); continue; }
            installs++;
            const name = manager === "npm" ? npmName(spec) : spec;
            if (!entry.packages.includes(`${manager}:${name}`)) at(`installs ${manager}:${name}, not one of the vendor's packages`);
          }
        }
      }
      if (urls.length === 0 && installs === 0) at("names no address or package it installs from");
    }
  }
  return problems;
}

const withTests = (platform: CatalogPlatform, method: InstallMethod): InstallMethod =>
  method.tested.length > 0 ? method : { ...method, tested: COMMAND_TESTS[`${platform}|${method.command}`] ?? [] };

const testedInstall = (platform: CatalogPlatform, install: PlatformInstall | null): PlatformInstall | null =>
  install === null ? null : { primary: withTests(platform, install.primary), alternatives: install.alternatives.map((method) => withTests(platform, method)) };

export const AGENT_CATALOG: readonly AgentCatalogEntry[] = CATALOG_ENTRIES.map((entry) => ({
  ...entry,
  install: { macos: testedInstall("macos", entry.install.macos), linux: testedInstall("linux", entry.install.linux), windows: testedInstall("windows", entry.install.windows) },
}));
