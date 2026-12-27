/**
 * The four agents scripts/send-conformance.ts sends to, each with a home of its own under the run's folder: its config
 * points it at the local model stub and answers its first-run questions, and its transcripts land there for the suite to
 * read. The user's own agent homes are never read or written.
 */
import { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { quietPort } from "../quiet-port.ts";

export type AgentKind = "claude" | "codex" | "pi" | "opencode";
export const AGENT_KINDS: readonly AgentKind[] = ["claude", "codex", "pi", "opencode"];

export interface AgentProfile {
  readonly kind: AgentKind;
  readonly home: string;
  /** The shell line that starts the agent in `cwd`, with its environment. */
  readonly command: string;
  /** Every user message the agent's own transcript holds, oldest first. */
  userMessages(): string[];
  /** Whether the agent asks before running a shell command, so a tool call leaves it at an approval dialog. */
  readonly asksApproval: boolean;
  /** The keys that answer a first-run question on `screen`, as a user would, or null when none is asked. */
  startupAnswer(screen: string): string[] | null;
}

const noStartupQuestion = (): null => null;

/**
 * Agents start without a display, so none reaches the user's clipboard: OpenCode reads the system clipboard on a paste.
 */
const NO_DISPLAY = "env -u WAYLAND_DISPLAY -u DISPLAY";

const STUB_KEY = "sk-ant-api03-send-conformance-stub-key-0000000000000000AA";
const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;
const envLine = (env: Record<string, string>): string => Object.entries(env).map(([name, value]) => `${name}=${quote(value)}`).join(" ");

/**
 * herdr's own hooks for the agent, as `herdr integration install` writes them for a user: they report the agent's state and
 * session to herdr. `HOME` points into the run's folder too, so the installer cannot reach the user's own config.
 */
function installIntegration(kind: AgentKind, root: string, env: Record<string, string>): string {
  const home = join(root, "install-home");
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  const result = Bun.spawnSync(["herdr", "integration", "install", kind], {
    env: { PATH: process.env["PATH"] ?? "", HOME: home, XDG_CONFIG_HOME: join(home, ".config"), ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) throw new Error(`herdr integration install ${kind}: ${result.stderr.toString()}${result.stdout.toString()}`);
  return home;
}

function installWebUiExtension(agentDir: string): void {
  const result = Bun.spawnSync(["bun", join(import.meta.dir, "..", "install-pi-integration.ts")], {
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) throw new Error(`install-pi-integration: ${result.stderr.toString()}${result.stdout.toString()}`);
}

function freePort(): number {
  return quietPort();
}

function filesUnder(dir: string, match: (name: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...filesUnder(path, match));
    else if (match(name)) found.push(path);
  }
  return found.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
}

function jsonLines(path: string): Array<Record<string, unknown>> {
  return readFileSync(path, "utf8").split("\n").filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line) as Record<string, unknown>]; } catch { return []; }
  });
}

const textOf = (content: unknown, type: string): string | undefined => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts = content.filter((part): part is { type: string; text: string } => typeof part === "object" && part !== null && (part as { type?: string }).type === type);
  return parts.length > 0 ? parts.map((part) => part.text).join("") : undefined;
};

function claudeProfile(root: string, cwd: string, stub: string): AgentProfile {
  const home = join(root, "claude");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, ".claude.json"), JSON.stringify({
    hasCompletedOnboarding: true,
    theme: "dark",
    autoUpdates: false,
    customApiKeyResponses: { approved: [STUB_KEY.slice(-20)], rejected: [] },
    projects: { [cwd]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true, projectOnboardingSeenCount: 1 } },
  }));
  writeFileSync(join(home, "settings.json"), JSON.stringify({ autoUpdatesChannel: "stable" }));
  const env = {
    CLAUDE_CONFIG_DIR: home,
    ANTHROPIC_BASE_URL: stub,
    ANTHROPIC_API_KEY: STUB_KEY,
    DISABLE_AUTOUPDATER: "1",
    DISABLE_TELEMETRY: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  installIntegration("claude", root, { CLAUDE_CONFIG_DIR: home });
  return {
    kind: "claude",
    home,
    startupAnswer: noStartupQuestion,
    asksApproval: true,
    command: `${NO_DISPLAY} ${envLine(env)} claude --model claude-haiku-4-5`,
    userMessages: () => filesUnder(join(home, "projects"), (name) => name.endsWith(".jsonl")).flatMap((path) => jsonLines(path)
      .filter((record) => record["type"] === "user" && record["isMeta"] !== true)
      .flatMap((record) => {
        const text = textOf((record["message"] as { content?: unknown } | undefined)?.content, "text");
        // Claude writes down by itself that a dialog was left, a moment later, and puts a long paste in tags of its own
        return text === undefined || text.startsWith("[Request interrupted by user") ? [] : [text.replace(/\n*<pasted_content id="([^"]+)">\n([\s\S]*?)\n<\/pasted_content id="\1">\n*/g, "$2")];
      })),
  };
}

function codexProfile(root: string, cwd: string, stub: string): AgentProfile {
  const home = join(root, "codex");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "config.toml"), [
    `model = "stub"`,
    `model_provider = "stub"`,
    `approval_policy = "on-request"`,
    `sandbox_mode = "workspace-write"`,
    `check_for_update_on_startup = false`,
    `[model_providers.stub]`,
    `name = "stub"`,
    `base_url = "${stub}/v1"`,
    `wire_api = "responses"`,
    `env_key = "SEND_CONFORMANCE_KEY"`,
    `[projects.${JSON.stringify(cwd)}]`,
    `trust_level = "trusted"`,
    // it would outlive the run
    `[features]`,
    `daemon_auto_start = false`,
    "",
  ].join("\n"));
  installIntegration("codex", root, { CODEX_HOME: home });
  return {
    kind: "codex",
    home,
    startupAnswer: (screen) => screen.includes("Trust all and continue") ? ["2", "Enter"] : null,
    asksApproval: true,
    command: `${NO_DISPLAY} ${envLine({ CODEX_HOME: home, SEND_CONFORMANCE_KEY: "stub" })} codex`,
    userMessages: () => filesUnder(join(home, "sessions"), (name) => name.startsWith("rollout-") && name.endsWith(".jsonl")).flatMap((path) => jsonLines(path)
      .flatMap((record) => {
        const payload = record["payload"] as { type?: string; item?: { type?: string; content?: unknown } } | undefined;
        if (record["type"] !== "event_msg" || payload?.type !== "item_completed" || payload.item?.type !== "UserMessage") return [];
        const text = textOf(payload.item.content, "text");
        return text === undefined ? [] : [text];
      })),
  };
}

function piProfile(root: string, stub: string): AgentProfile {
  const home = join(root, "pi");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "models.json"), JSON.stringify({
    providers: {
      stub: {
        baseUrl: stub,
        api: "anthropic-messages",
        apiKey: "stub",
        models: [{ id: "stub", name: "Stub", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 8192 }],
      },
    },
  }));
  writeFileSync(join(home, "settings.json"), JSON.stringify({ defaultProvider: "stub", defaultModel: "stub", quietStartup: true, collapseChangelog: true }));
  mkdirSync(join(home, "extensions"), { recursive: true });
  installIntegration("pi", root, { PI_CODING_AGENT_DIR: home });
  // the web UI's own extension, which docs/guide.md has a pi user install: Chat sends to pi go by the branch it confirms
  installWebUiExtension(home);
  return {
    kind: "pi",
    home,
    startupAnswer: noStartupQuestion,
    asksApproval: false,
    command: `${NO_DISPLAY} ${envLine({ PI_CODING_AGENT_DIR: home })} pi --provider stub --model stub`,
    userMessages: () => filesUnder(join(home, "sessions"), (name) => name.endsWith(".jsonl")).flatMap((path) => jsonLines(path)
      .filter((record) => record["type"] === "message" && (record["message"] as { role?: string } | undefined)?.role === "user")
      .flatMap((record) => {
        const text = textOf((record["message"] as { content?: unknown }).content, "text");
        return text === undefined ? [] : [text];
      })),
  };
}

function openCodeProfile(root: string, stub: string): AgentProfile {
  const home = join(root, "opencode");
  const config = join(home, "config"), data = join(home, "data"), state = join(home, "state");
  for (const dir of [join(config, "opencode"), data, state]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(config, "opencode", "opencode.json"), JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    model: "stub/stub",
    autoupdate: false,
    share: "disabled",
    permission: { bash: "ask" },
    provider: { stub: { npm: "@ai-sdk/openai-compatible", name: "Stub", options: { baseURL: `${stub}/v1`, apiKey: "stub" }, models: { stub: { name: "Stub" } } } },
  }));
  // OpenCode's background service listens on one fixed port by default, which the user's own OpenCode may hold
  writeFileSync(join(config, "opencode", "service.json"), JSON.stringify({ port: freePort() }));
  // herdr installs OpenCode's plugins under HOME/.config, whatever XDG_CONFIG_HOME says
  cpSync(join(installIntegration("opencode", root, {}), ".config", "opencode"), join(config, "opencode"), { recursive: true });
  return {
    kind: "opencode",
    home,
    startupAnswer: noStartupQuestion,
    asksApproval: true,
    command: `${NO_DISPLAY} ${envLine({ XDG_CONFIG_HOME: config, XDG_DATA_HOME: data, XDG_STATE_HOME: state })} opencode`,
    userMessages: () => {
      const path = join(data, "opencode", "opencode.db");
      if (!existsSync(path)) return [];
      const db = new Database(path, { readonly: true });
      try {
        const rows = db.query("SELECT data FROM session_message WHERE type = 'user' ORDER BY time_created, seq").all() as Array<{ data: string }>;
        return rows.map((row) => {
          const { text } = JSON.parse(row.data) as { text?: unknown };
          return typeof text === "string" ? text : "";
        });
      } finally {
        db.close();
      }
    },
  };
}

export function agentProfile(kind: AgentKind, root: string, cwd: string, stub: string): AgentProfile {
  if (kind === "claude") return claudeProfile(root, cwd, stub);
  if (kind === "codex") return codexProfile(root, cwd, stub);
  if (kind === "pi") return piProfile(root, stub);
  return openCodeProfile(root, stub);
}
