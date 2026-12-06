/**
 * How the agent-matrix run installs each agent into its own prefix, configures it inside the run's HOME, and points it
 * at the model: the run's endpoint (an OpenAI-compatible base and an Anthropic Messages base with one key and one
 * model), or, without one, a closed local port so nothing leaves the host. Config files name the key only by its
 * environment variable; the key itself reaches nothing but the agent's own pane (AgentSetup.launchEnv).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface ModelEndpoint {
  key: string;
  /** OpenAI-compatible base, ending in /v1 */
  openaiBase: string;
  /** Anthropic Messages base (the client adds /v1/messages) */
  anthropicBase: string;
  model: string;
}

export interface SetupContext {
  env: Record<string, string>;
  dirs: Record<"home" | "config" | "state" | "data" | "cache" | "run" | "ovis" | "prefix" | "work" | "tmp", string>;
  endpoint: ModelEndpoint | null;
  run(command: string[], options?: { cwd?: string; timeoutMs?: number }): Promise<{ code: number; out: string }>;
}

export interface AgentSetup {
  version: string | null;
  /** the environment of the agent's own pane: the model's address and key go here and nowhere else */
  launchEnv: Record<string, string>;
  /** the arguments Ovis starts the agent with (agent.args): its model and a mode that asks before edits and commands */
  launchArgs?: string[];
  /** first-run screens a person passes with a key: when the screen shows `when`, the run sends `keys` */
  startKeys?: { when: string; keys: string[]; repeat?: number }[];
}

export interface AgentSpec {
  kind: string;
  /** why the agent cannot reach this run's model, when it cannot: its model scenarios are N/A with this reason */
  noModel?: string;
  /**
   * Ovis binds this agent's chat only by proving its session through unix socket peers (`ss`, server/unix-peer.ts),
   * so on a host whose kernel names no peer its chat scenarios are skipped, not failed
   */
  chatNeedsPeerProof?: boolean;
  noUpdateEnv: Record<string, string>;
  setup(context: SetupContext): Promise<AgentSetup>;
}

/** A port nothing listens on: an agent pointed here fails its model call at once and locally. */
export const CLOSED = "http://127.0.0.1:9";
const NO_KEY = "agent-matrix-no-model";
const MODEL = "deepseek-v4.1-flash";

const openai = (context: SetupContext) => context.endpoint?.openaiBase ?? `${CLOSED}/v1`;
const anthropic = (context: SetupContext) => context.endpoint?.anthropicBase ?? CLOSED;
const model = (context: SetupContext) => context.endpoint?.model ?? MODEL;
const key = (context: SetupContext) => context.endpoint?.key ?? NO_KEY;

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode: 0o600 });
}

async function must(context: SetupContext, command: string[], what: string, timeoutMs = 900_000): Promise<string> {
  const result = await context.run(command, { timeoutMs });
  if (result.code !== 0) throw new Error(`${what} exited ${result.code}: ${result.out.slice(-600)}`);
  return result.out;
}

async function versionOf(context: SetupContext, bin: string, flag = "--version"): Promise<string | null> {
  const result = await context.run([bin, flag], { timeoutMs: 60_000 });
  const lines = result.out.trim().split("\n").filter(Boolean);
  const line = lines.find((text) => /\d+\.\d+/.test(text)) ?? lines.at(-1) ?? "";
  return result.code === 0 && line ? line.slice(0, 120) : null;
}

async function npm(context: SetupContext, pkg: string, bin: string): Promise<string | null> {
  await must(context, ["npm", "install", "-g", "--no-audit", "--no-fund", pkg], `npm install ${pkg}`);
  return versionOf(context, join(context.dirs.prefix, "bin", bin));
}

/** A vendor's installer script, fetched to a file first and run with the run's HOME (its default target is under it). */
async function script(context: SetupContext, url: string, env: Record<string, string>, args: string[], bin: string): Promise<string | null> {
  const file = join(context.dirs.tmp, "install.sh");
  await must(context, ["curl", "-fsSL", "-o", file, url], `download ${url}`, 120_000);
  const assignments = Object.entries(env).map(([name, value]) => `${name}=${value}`);
  await must(context, ["env", ...assignments, "bash", file, ...args], `installer ${url}`);
  return versionOf(context, bin);
}

const local = (context: SetupContext, bin: string) => join(context.dirs.home, ".local", "bin", bin);
const prefixed = (context: SetupContext, bin: string) => join(context.dirs.prefix, "bin", bin);

const claude: AgentSpec = {
  kind: "claude",
  noUpdateEnv: { DISABLE_AUTOUPDATER: "1", DISABLE_UPDATES: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1" },
  async setup(context) {
    const version = await npm(context, "@anthropic-ai/claude-code", "claude");
    put(join(context.dirs.home, ".claude.json"), JSON.stringify({
      hasCompletedOnboarding: true,
      theme: "dark",
      projects: { [context.dirs.work]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
    }, null, 2));
    // without explicit ask rules Claude Code runs a harmless shell command or a workspace write without asking
    put(join(context.dirs.home, ".claude", "settings.json"), JSON.stringify({ permissions: { ask: ["Bash", "Edit", "Write", "NotebookEdit"] } }, null, 2));
    return {
      version,
      launchEnv: {
        ANTHROPIC_BASE_URL: anthropic(context),
        ANTHROPIC_AUTH_TOKEN: key(context),
        ANTHROPIC_MODEL: model(context),
        ANTHROPIC_DEFAULT_OPUS_MODEL: model(context),
        ANTHROPIC_DEFAULT_SONNET_MODEL: model(context),
        ANTHROPIC_DEFAULT_HAIKU_MODEL: model(context),
        CLAUDE_CODE_SUBAGENT_MODEL: model(context),
        API_TIMEOUT_MS: "300000",
      },
      launchArgs: ["--permission-mode", "default"],
    };
  },
};

const codex: AgentSpec = {
  kind: "codex",
  noUpdateEnv: {},
  async setup(context) {
    const version = await npm(context, "@openai/codex", "codex");
    put(join(context.dirs.home, ".codex", "config.toml"), [
      `model = ${JSON.stringify(model(context))}`,
      `model_provider = "agent_matrix"`,
      `web_search = "disabled"`,
      `check_for_update_on_startup = false`,
      `approval_policy = "on-request"`,
      // read-only, so a write or a shell command that writes asks for approval (workspace-write runs them unasked)
      `sandbox_mode = "read-only"`,
      ``,
      `[model_providers.agent_matrix]`,
      `name = "Agent Matrix"`,
      `base_url = ${JSON.stringify(openai(context))}`,
      `env_key = "AGENT_MATRIX_KEY"`,
      `wire_api = "responses"`,
      `requires_openai_auth = false`,
      `supports_websockets = false`,
      ``,
      `[analytics]`,
      `enabled = false`,
      ``,
      `[projects.${JSON.stringify(context.dirs.work)}]`,
      `trust_level = "trusted"`,
      ``,
    ].join("\n"));
    return { version, launchEnv: { AGENT_MATRIX_KEY: key(context) } };
  },
};

const opencode: AgentSpec = {
  kind: "opencode",
  noUpdateEnv: { OPENCODE_DISABLE_AUTOUPDATE: "1" },
  async setup(context) {
    const version = await npm(context, "@opencode/cli@latest", "opencode");
    put(join(context.dirs.config, "opencode", "opencode.json"), JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      model: `agent-matrix/${model(context)}`,
      small_model: `agent-matrix/${model(context)}`,
      update: "disable",
      providers: {
        "agent-matrix": {
          env: ["DEEPSEEK_API_KEY"],
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: openai(context) },
          models: { [model(context)]: { name: "DeepSeek Flash (gateway)" } },
        },
      },
      permissions: [
        { action: "edit", resource: "*", effect: "ask" },
        { action: "shell", resource: "*", effect: "ask" },
      ],
    }, null, 2));
    // OpenCode 2 takes no -m at launch; the config's model is the session's
    return { version, launchEnv: { DEEPSEEK_API_KEY: key(context) } };
  },
};

function piFamilyYaml(context: SetupContext): string {
  return [
    "providers:",
    "  agent-matrix:",
    `    baseUrl: ${JSON.stringify(openai(context))}`,
    "    apiKey: DEEPSEEK_API_KEY",
    "    api: openai-completions",
    "    auth: apiKey",
    "    models:",
    `      - id: ${JSON.stringify(model(context))}`,
    "        name: DeepSeek Flash (gateway)",
    "        api: openai-completions",
    "        input: [text]",
    "        contextWindow: 128000",
    "        maxTokens: 8192",
    "",
  ].join("\n");
}

function piFamilyJson(context: SetupContext): string {
  return JSON.stringify({
    providers: {
      "agent-matrix": {
        baseUrl: openai(context),
        api: "openai-completions",
        apiKey: "$DEEPSEEK_API_KEY",
        models: [{ id: model(context), name: "DeepSeek Flash (gateway)", input: ["text"], contextWindow: 128000, maxTokens: 8192 }],
      },
    },
  }, null, 2);
}

const omp: AgentSpec = {
  kind: "omp",
  noUpdateEnv: {},
  async setup(context) {
    const version = await npm(context, "@oh-my-pi/pi-coding-agent", "omp");
    put(join(context.dirs.home, ".omp", "agent", "models.yml"), piFamilyYaml(context));
    put(join(context.dirs.home, ".omp", "agent", "config.yml"), `startup:\n  checkUpdate: false\nupdate:\n  auto: false\nmarketplace:\n  autoUpdate: off\ntelemetry:\n  otlpExportEnabled: false\nmodelRoles:\n  default: agent-matrix/${model(context)}\n`);
    return {
      version,
      // a first start opens omp's six-step setup (sign-in first); Esc skips each step
      startKeys: [{ when: "Setup step", keys: ["Escape"], repeat: 8 }],
      launchEnv: { DEEPSEEK_API_KEY: key(context), PI_CODING_AGENT_DIR: join(context.dirs.home, ".omp", "agent") }, launchArgs: ["--model", `agent-matrix/${model(context)}`, "--approval-mode", "always-ask-cached"] };
  },
};

const omo: AgentSpec = {
  kind: "omo",
  noUpdateEnv: { OMO_NO_UPDATE: "1" },
  async setup(context) {
    const version = await script(context, "https://get.omo.dev/install.sh", { OMO_INSTALL_DIR: join(context.dirs.prefix, "bin"), OMO_NO_MODIFY_PATH: "1" }, [], prefixed(context, "omo"));
    put(join(context.dirs.home, ".omo", "agent", "models.json"), piFamilyJson(context));
    put(join(context.dirs.home, ".omo", "omo.jsonc"), JSON.stringify({ telemetry: { enabled: false } }));
    return { version, launchEnv: { DEEPSEEK_API_KEY: key(context) }, launchArgs: ["--model", `agent-matrix/${model(context)}`] };
  },
};

const pi: AgentSpec = {
  kind: "pi",
  noUpdateEnv: {},
  async setup(context) {
    const version = await npm(context, "@earendil-works/pi-coding-agent", "pi");
    const dir = join(context.dirs.home, ".pi", "agent");
    put(join(dir, "models.json"), piFamilyJson(context));
    // Ovis's own bridge for Pi chats (notes: without it a v3 session reads scrollback/not_found)
    await must(context, ["bun", join(process.cwd(), "scripts", "install-pi-integration.ts")], "install-pi-integration", 300_000).catch((error) => { console.warn(`pi integration: ${error}`); return ""; });
    return { version, launchEnv: { DEEPSEEK_API_KEY: key(context), PI_CODING_AGENT_DIR: dir }, launchArgs: ["--model", `agent-matrix/${model(context)}`] };
  },
};

const gjc: AgentSpec = {
  kind: "gjc",
  noUpdateEnv: {},
  async setup(context) {
    const version = await script(context, "https://raw.githubusercontent.com/Yeachan-Heo/gajae-code/main/scripts/install.sh", { GJC_INSTALL_DIR: join(context.dirs.prefix, "bin") }, [], prefixed(context, "gjc"));
    put(join(context.dirs.home, ".gjc", "agent", "models.yml"), piFamilyYaml(context));
    return {
      version,
      launchEnv: { DEEPSEEK_API_KEY: key(context) },
      launchArgs: ["--model", `agent-matrix/${model(context)}`],
      // 0.22 first asks for a language (Esc keeps English), then offers its onboarding (the third choice is "Later")
      startKeys: [{ when: "Esc use English", keys: ["Escape"] }, { when: "Open the GJC command guide", keys: ["Down", "Down", "Enter"] }],
    };
  },
};

const hermes: AgentSpec = {
  kind: "hermes",
  noUpdateEnv: {},
  async setup(context) {
    const version = await script(context, "https://hermes-agent.nousresearch.com/install.sh", {}, ["--dir", join(context.dirs.prefix, "hermes-agent"), "--skip-setup", "--skip-browser", "--skip-computer-use"], local(context, "hermes"));
    const home = join(context.dirs.home, ".hermes");
    put(join(home, "config.yaml"), [
      "model:",
      `  default: ${JSON.stringify(model(context))}`,
      "  provider: custom",
      `  base_url: ${JSON.stringify(openai(context))}`,
      "  key_env: DEEPSEEK_API_KEY",
      "terminal:",
      "  home_mode: profile",
      "",
    ].join("\n"));
    // its first start asks whether to share usage metrics with Nous: Esc leaves it off
    return { version, launchEnv: { DEEPSEEK_API_KEY: key(context), HERMES_HOME: home }, startKeys: [{ when: "hermes setup telemetry", keys: ["Escape"] }] };
  },
};

const grok: AgentSpec = {
  kind: "grok",
  noUpdateEnv: {},
  async setup(context) {
    const version = await script(context, "https://x.ai/cli/install.sh", { GROK_BIN_DIR: join(context.dirs.prefix, "bin") }, [], prefixed(context, "grok"));
    put(join(context.dirs.home, ".grok", "config.toml"), [
      "[cli]", "auto_update = false", "",
      "[features]", "telemetry = false", "",
      "[telemetry]", "trace_upload = false", "",
      "[model.agent-matrix]",
      'name = "DeepSeek Flash (gateway)"',
      `model = ${JSON.stringify(model(context))}`,
      `base_url = ${JSON.stringify(openai(context))}`,
      'api_backend = "chat_completions"',
      'env_key = "DEEPSEEK_API_KEY"',
      "",
    ].join("\n"));
    return { version, launchEnv: { DEEPSEEK_API_KEY: key(context) }, launchArgs: ["--model", "agent-matrix"] };
  },
};

const copilot: AgentSpec = {
  kind: "copilot",
  noUpdateEnv: {},
  async setup(context) {
    const version = await npm(context, "@github/copilot", "copilot");
    // the run's folder only, so Copilot's folder-trust dialog does not hold the first message
    put(join(context.dirs.home, ".copilot", "config.json"), JSON.stringify({ trusted_folders: [context.dirs.work], banner: "never" }, null, 2));
    return {
      version,
      launchEnv: {
        COPILOT_PROVIDER_TYPE: "anthropic",
        COPILOT_PROVIDER_BASE_URL: anthropic(context),
        COPILOT_PROVIDER_API_KEY: key(context),
        COPILOT_MODEL: model(context),
        COPILOT_OFFLINE: "true",
      },
      // what Ovis's own hint asks for on Linux: without its local UI server Ovis cannot read Copilot's chat
      launchArgs: ["--ui-server", "--port=0"],
    };
  },
};

const cmd: AgentSpec = {
  kind: "cmd",
  noUpdateEnv: { CMD_LOCAL_ONLY: "1", COMMANDCODE_SKIP_UPDATES: "1", DO_NOT_TRACK: "1" },
  async setup(context) {
    const version = await npm(context, "command-code", "cmd");
    put(join(context.dirs.home, ".commandcode", "providers.json"), JSON.stringify({
      provider: {
        "agent-matrix": {
          api: "anthropic-messages",
          baseURL: anthropic(context),
          apiKey: "$DEEPSEEK_API_KEY",
          models: { [model(context)]: { contextWindow: 128000, maxOutput: 8192 } },
        },
      },
    }, null, 2));
    put(join(context.dirs.work, ".commandcode", "settings.json"), JSON.stringify({ permissions: { ask: ["Shell", "Edit", "Write"] } }));
    return {
      version,
      launchEnv: { DEEPSEEK_API_KEY: key(context), CMD_LOCAL_ONLY: "1", COMMANDCODE_SKIP_UPDATES: "1", DO_NOT_TRACK: "1" },
      launchArgs: ["--local-only", "--model", `agent-matrix/${model(context)}`, "--permission-mode", "default"],
      // 1.95.0 still opens its sign-in on a first start with --local-only; Ctrl+O there is its own way to a provider of one's own
      startKeys: [{ when: "to use your own provider without an account", keys: ["C-o"] }],
    };
  },
};

const letta: AgentSpec = {
  kind: "letta",
  noModel: "Letta Code reaches a custom OpenAI-compatible endpoint only through its interactive /connect flow; no config-only setup for this gateway exists (its DEEPSEEK_API_KEY provider is hardwired to api.deepseek.com, whose account has no balance)",
  noUpdateEnv: { DISABLE_AUTOUPDATER: "1", DO_NOT_TRACK: "1" },
  async setup(context) {
    const version = await npm(context, "@letta-ai/letta-code", "letta");
    return { version, launchEnv: { LETTA_CONFIG_DIR: join(context.dirs.home, ".letta") }, launchArgs: ["--backend", "local", "--permission-mode", "strict"] };
  },
};

const dsh: AgentSpec = {
  kind: "dsh-tui",
  noUpdateEnv: { DSH_TELEMETRY_MODE: "DISABLED", DSH_TUI_UPDATE_LAUNCHER: "0", DSH_TUI_UPDATE_ENGINE: "0" },
  async setup(context) {
    // its engine needs Node >= 24.9, newer than the VMs' Node 22: a Node 24 of the run's own goes first on PATH;
    // the engine publishes prereleases only, so `@deepseek-ai/dsh` alone matches no version: the pair dsh-tui names is pinned
    await must(context, ["npm", "install", "-g", "--no-audit", "--no-fund", "node@24", "pnpm@10", "@deepseek-ai/dsh@0.2.2-rc.5", "@deepseek-harness-tui/dsh-tui@0.20.2"], "npm install dsh");
    const version = await versionOf(context, prefixed(context, "dsh-tui"));
    const dshHome = join(context.dirs.home, ".dsh");
    put(join(dshHome, "profiles", "dsh-tui", "cordis.patch.yml"), [
      "- id: dsh-tui", "  config:", "    provider: deepseek-official", `    model: ${JSON.stringify(model(context))}`,
      "- id: plugin-package-inventory-deepseek", "  config:", "    enabled: false",
      "- id: session-log-deepseek", "  config:", "    enabled: false", "",
    ].join("\n"));
    return { version, launchEnv: { DEEPSEEK_API_KEY: key(context), DEEPSEEK_BASE_URL: openai(context), DSH_HOME: dshHome } };
  },
};

const NO_ENDPOINT = (name: string, why: string) => `${name} has no custom inference endpoint (${why}); it cannot use this run's model`;

const devin: AgentSpec = {
  kind: "devin",
  noModel: NO_ENDPOINT("Devin CLI", "its models are Cognition's catalog, behind a Devin sign-in"),
  noUpdateEnv: {},
  async setup(context) {
    put(join(context.dirs.config, "devin", "config.json"), JSON.stringify({ auto_update: false }));
    const version = await script(context, "https://cli.devin.ai/install.sh", { DEVIN_SKIP_SETUP: "1", CI: "1" }, [], local(context, "devin")).catch(async (error) => {
      // the installer ends with `devin setup`, which wants a browser sign-in: the binary is in place by then
      const found = await versionOf(context, local(context, "devin"));
      if (found === null) throw error;
      return found;
    });
    return { version, launchEnv: {} };
  },
};

const kiro: AgentSpec = {
  kind: "kiro",
  noModel: NO_ENDPOINT("Kiro CLI", "its models are Kiro-managed, behind an AWS/Kiro sign-in"),
  noUpdateEnv: {},
  async setup(context) {
    put(join(context.dirs.home, ".kiro", "settings", "cli.json"), JSON.stringify({ "telemetry.enabled": false, "codeWhisperer.shareCodeWhispererContentWithAWS": false }));
    const version = await script(context, "https://cli.kiro.dev/install", {}, ["--no-modify-path"], local(context, "kiro-cli"));
    return { version, launchEnv: {} };
  },
};

const qwen: AgentSpec = {
  kind: "qwen",
  noUpdateEnv: { QWEN_USAGE_STATISTICS_ENABLED: "0", QWEN_TELEMETRY_ENABLED: "0" },
  async setup(context) {
    const version = await npm(context, "@qwen-code/qwen-code", "qwen");
    put(join(context.dirs.home, ".qwen", "settings.json"), JSON.stringify({
      security: { auth: { selectedType: "openai" } },
      model: { name: model(context) },
      modelProviders: { openai: [{ id: model(context), name: "DeepSeek Flash (gateway)", baseUrl: openai(context), envKey: "DEEPSEEK_API_KEY", wireApi: "chat-completions" }] },
      general: { enableAutoUpdate: false },
      privacy: { usageStatisticsEnabled: false },
      telemetry: { enabled: false },
    }, null, 2));
    return { version, launchEnv: { DEEPSEEK_API_KEY: key(context) }, launchArgs: ["--approval-mode", "default"] };
  },
};

const kimi: AgentSpec = {
  kind: "kimi",
  noUpdateEnv: { KIMI_CODE_NO_AUTO_UPDATE: "1", KIMI_DISABLE_TELEMETRY: "1" },
  async setup(context) {
    const version = await script(context, "https://code.kimi.com/kimi-code/install.sh", { KIMI_INSTALL_DIR: context.dirs.prefix, KIMI_NO_MODIFY_PATH: "1" }, [], prefixed(context, "kimi"));
    const home = join(context.dirs.home, ".kimi-code");
    put(join(home, "config.toml"), [
      'default_model = "agent-matrix"',
      'default_permission_mode = "manual"',
      "",
      "[providers.agent-matrix]",
      'type = "openai"',
      `base_url = ${JSON.stringify(openai(context))}`,
      'api_key_env = "DEEPSEEK_API_KEY"',
      "",
      "[models.agent-matrix]",
      'provider = "agent-matrix"',
      `model = ${JSON.stringify(model(context))}`,
      'display_name = "DeepSeek Flash (gateway)"',
      "max_context_size = 128000",
      'capabilities = ["tool_use"]',
      "",
    ].join("\n"));
    return { version, launchEnv: { DEEPSEEK_API_KEY: key(context), KIMI_CODE_HOME: home }, launchArgs: ["--model", "agent-matrix"] };
  },
};

const droid: AgentSpec = {
  kind: "droid",
  noUpdateEnv: { OTEL_CUSTOMER_ENABLED: "false" },
  async setup(context) {
    const version = await script(context, "https://app.factory.ai/cli", {}, [], local(context, "droid"));
    put(join(context.dirs.home, ".factory", "settings.json"), JSON.stringify({
      customModels: [{ id: "custom:agent-matrix", model: model(context), displayName: "DeepSeek Flash (gateway)", provider: "generic-chat-completion-api", baseUrl: openai(context), apiKey: "${DEEPSEEK_API_KEY}" }],
      model: "custom:agent-matrix",
      sessionDefaultSettings: { autonomyLevel: "off", model: "custom:agent-matrix" },
    }, null, 2));
    return { version, launchEnv: { DEEPSEEK_API_KEY: key(context) } };
  },
};

const primeAgent: AgentSpec = {
  kind: "prime-agent",
  // server/prime.ts finds the TUI's daemon by its socket peer
  chatNeedsPeerProof: true,
  noUpdateEnv: {},
  async setup(context) {
    const version = await script(context, "https://app.primeintellect.ai/prime-agent/install.sh", { PRIME_AGENT_RUST_PREFIX: context.dirs.prefix, PRIME_AGENT_UV_BIN_DIR: join(context.dirs.prefix, "bin") }, [], prefixed(context, "prime-agent"));
    const dir = join(context.dirs.home, ".prime", "agent");
    put(join(dir, "models.json"), JSON.stringify({
      providers: { "agent-matrix": { baseUrl: openai(context), apiKey: "DEEPSEEK_API_KEY", api: "openai-completions", authHeader: true, models: [{ id: model(context), name: "DeepSeek Flash (gateway)", input: ["text"], contextWindow: 128000, maxTokens: 8192 }] } },
    }, null, 2));
    // its first start asks whether to share traces: Down then Enter picks "Not now"
    return { version, launchEnv: { DEEPSEEK_API_KEY: key(context), PRIME_AGENT_CODING_AGENT_DIR: dir }, launchArgs: ["--model", `agent-matrix/${model(context)}`], startKeys: [{ when: "Trace sharing", keys: ["Down", "Enter"] }] };
  },
};

const muse: AgentSpec = {
  kind: "muse",
  noModel: NO_ENDPOINT("Muse Code", "its models are Meta's, behind META_API_KEY or a Meta sign-in"),
  noUpdateEnv: { MUSE_NO_AUTO_UPDATE: "1" },
  async setup(context) {
    const version = await script(context, "https://dev.meta.ai/install.sh", { MUSE_INSTALL_DIR: join(context.dirs.prefix, "bin"), MUSE_NO_MODIFY_PATH: "1" }, [], prefixed(context, "muse"));
    // its first start asks to trust the run's folder: Enter picks "Trust and continue"
    return { version, launchEnv: {}, startKeys: [{ when: "Do you trust this workspace", keys: ["Enter"] }] };
  },
};

export const AGENTS: Readonly<Record<string, AgentSpec>> = { claude, codex, opencode, omp, omo, pi, gjc, hermes, grok, copilot, cmd, letta, "dsh-tui": dsh, devin, kiro, qwen, kimi, droid, "prime-agent": primeAgent, muse };
