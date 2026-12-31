/** Launch rules, catalog, skills, integrations, models, statusline and runtime contracts locked to packages/protocol/* in apps/host/services/next-settings.ts. */
export const CLAUDE_LAUNCH_MODES = ["default", "acceptEdits", "auto", "plan", "dontAsk", "bypassPermissions"] as const;
export type ClaudeLaunchMode = (typeof CLAUDE_LAUNCH_MODES)[number];
export const CODEX_LAUNCH_MODES = ["default", "readOnly", "auto", "fullAccess"] as const;
export type CodexLaunchMode = (typeof CODEX_LAUNCH_MODES)[number];
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const CODEX_EFFORTS = ["low", "medium", "high", "xhigh", "max", "ultra"] as const;
export const MODEL_NAME = /^[A-Za-z0-9][\w.:/-]*(?:\[[A-Za-z0-9]+\])?$/;
export const PERMISSION_ON = "on", ALL_USAGE_MACHINES = "*", MIN_HC_VERSION = "0.1.23";

export type AgentPermission =
  | { readonly kind: "switch"; readonly args: readonly string[] }
  | { readonly kind: "modes"; readonly flag: string; readonly modes: readonly string[]; readonly skip: string };

export const AGENT_PERMISSIONS: Readonly<Record<string, AgentPermission>> = {
  opencode: { kind: "switch", args: ["--auto"] },
  grok: { kind: "modes", flag: "--permission-mode", modes: ["default", "acceptEdits", "auto", "dontAsk", "bypassPermissions", "plan"], skip: "bypassPermissions" },
  agy: { kind: "switch", args: ["--dangerously-skip-permissions"] },
  devin: { kind: "modes", flag: "--permission-mode", modes: ["auto", "accept-edits", "smart", "dangerous"], skip: "dangerous" },
  gemini: { kind: "modes", flag: "--approval-mode", modes: ["default", "auto_edit", "yolo", "plan"], skip: "yolo" },
  kimi: { kind: "switch", args: ["--auto"] },
  muse: { kind: "modes", flag: "--approval-mode", modes: ["untrusted", "on-request", "never"], skip: "never" },
  omp: { kind: "modes", flag: "--approval-mode", modes: ["always-ask", "always-ask-cached", "write", "yolo"], skip: "yolo" },
  omo: { kind: "modes", flag: "--permission-preset", modes: ["ask", "read-only", "auto", "accept-edits", "workspace", "full-access"], skip: "full-access" },
  droid: { kind: "modes", flag: "--auto", modes: ["low", "medium", "high"], skip: "high" },
  qwen: { kind: "modes", flag: "--approval-mode", modes: ["plan", "default", "auto-edit", "auto", "yolo"], skip: "yolo" },
};

export const SUPPORTED_AGENT_KINDS: ReadonlySet<string> = new Set(["claude", "codex", "omp", "omo", "pi", "opencode", "grok", "hermes", "agy", "devin", "gjc", "kimi", "muse", "gemini", "letta", "dsh-tui"]);
export const AGENT_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  claude: "Claude Code", codex: "Codex", opencode: "OpenCode", grok: "Grok Build", agy: "Antigravity", qwen: "Qwen Code",
  "prime-agent": "Prime Agent", omp: "Oh My Pi", omo: "OmO", pi: "pi", letta: "Letta Code", droid: "Droid", "dsh-tui": "DeepSeek Harness", hermes: "Hermes",
  devin: "Devin CLI", gemini: "Gemini CLI", gjc: "Gajae Code", kimi: "Kimi Code", muse: "Muse Code",
};
export const agentDisplayName = (kind: string): string => Object.hasOwn(AGENT_DISPLAY_NAMES, kind) ? AGENT_DISPLAY_NAMES[kind]! : kind;
export const skipPermission = (p: AgentPermission): string => p.kind === "switch" ? PERMISSION_ON : p.skip;

export interface ModelCapability { readonly model: boolean; readonly efforts: readonly string[] }
const MODEL_ONLY: ModelCapability = { model: true, efforts: [] };
export const MODEL_CAPABILITIES: Readonly<Record<string, ModelCapability>> = {
  claude: { model: true, efforts: CLAUDE_EFFORTS }, codex: { model: true, efforts: CODEX_EFFORTS },
  agy: { model: true, efforts: ["low", "medium", "high", "xhigh", "max"] },
  hermes: { model: true, efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] },
  "prime-agent": { model: true, efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"] },
  "dsh-tui": { model: false, efforts: ["off", "low", "high", "max"] },
  gjc: { model: true, efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"] },
  muse: { model: true, efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] },
  devin: MODEL_ONLY, gemini: MODEL_ONLY, kimi: MODEL_ONLY,
  grok: MODEL_ONLY, omp: MODEL_ONLY, omo: MODEL_ONLY, pi: MODEL_ONLY, letta: MODEL_ONLY, qwen: MODEL_ONLY,
};
export const MODEL_ALIASES: Readonly<Record<string, readonly string[]>> = { claude: ["sonnet", "opus", "haiku"] };
export const modelCapability = (kind: string): ModelCapability => Object.hasOwn(MODEL_CAPABILITIES, kind) ? MODEL_CAPABILITIES[kind]! : { model: false, efforts: [] };

const HC_MIN = MIN_HC_VERSION.split(".").map(Number);
export function supportedHcVersion(version: unknown): boolean {
  if (typeof version !== "string") return false;
  const p = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (!p) return false;
  for (const [i, want] of HC_MIN.entries()) { const have = Number(p[i + 1]); if (have !== want) return have > want; }
  return p[4] === undefined;
}

export interface AgentInstallState { auth_mode?: "gemini-api-key"; installed: boolean | null; binary: string | null; on_path: boolean | null; version: string | null; version_error: "timeout" | "unreadable" | "failed" | null; meets_min_version: boolean | null }
export interface AgentCatalogRow { id: string; name: string; detect: { binaries: readonly string[] }; sign_in: { provider: string | null; in_agent: string | null } | null; install: { primary: { command: string } } | null; no_install: string | null; min_version: { version: string; reason: string } | null; state: AgentInstallState }
/** What an install that has begun answers: the terminal it runs in. */
export interface AgentTabStarted { pane_id: string; workspace_id: string; command: string; shell: "posix" | "powershell" | "cmd" }
/** Recent install terminals by agent ID. Older hosts omit `installs`. */
export interface AgentCatalogResponse { platform: "macos" | "linux" | "windows" | null; agents: AgentCatalogRow[]; path_problem?: string; installs?: Record<string, { pane_id: string; ended: boolean }> }
export interface AgentIntegration { target: string; label: string; command: string; available: boolean; state: "not_installed" | "current" | "outdated" | (string & {}) }
export interface IntegrationsResponse { integrations: AgentIntegration[] }
export type AgentSkillPlace = "agents" | "claude" | "agy";
export type AgentSkillCopy =
  | { place: AgentSkillPlace; path: string; state: "installed"; version: string | null }
  | { place: AgentSkillPlace; path: string; state: "missing"; version: null }
  | { place: AgentSkillPlace; path: string; state: "customized"; version: null };
export interface AgentSkill { name: string; copies: AgentSkillCopy[] }
export interface AgentSkillsResponse { app_version: string; removed: boolean; outdated: boolean; skills: AgentSkill[] }
export interface AgentSkillsChange { action: "install" | "remove" }
export interface AgentModelEffort { id: string; label: string; default?: boolean }
export interface AgentModelChoice { id: string; label: string; detail?: string; efforts?: AgentModelEffort[] }
export interface AgentModelsResponse { models: AgentModelChoice[]; efforts: AgentModelEffort[] }
export interface StatuslineState { installed: boolean; supported: boolean }
/** Why /api/usage/statusline refuses a request by its form alone, null where it takes it: the ways' PC answers by it (locked to the real one in apps/host/services/next-settings.test.ts). */
export function statuslineRefusal(method: string, body: unknown): { status: number; code: string; message: string } | null {
  if (method === "GET") return null;
  if (method !== "POST") return { status: 405, code: "method_not_allowed", message: "Use GET or POST /api/usage/statusline" };
  const { enabled, ...more } = typeof body === "object" && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : {};
  return typeof enabled === "boolean" && Object.keys(more).length === 0 ? null : { status: 400, code: "invalid_body", message: "Send { \"enabled\": true } or { \"enabled\": false }" };
}
export type RuntimeName = "herdr" | "herdr-core";
export interface HerdrCoreFacts { version: string | null; session: string | null; running: boolean; login_env_missing?: true }
export interface HerdrRuntimeFacts { serving: RuntimeName; source: "env" | "saved" | "detected"; tui: { installed: boolean; running: boolean }; app_installed: boolean; switch_to: RuntimeName | null; locked: "env" | "unmanaged" | "platform" | null; fallback?: "no_herdr_core" | "herdr_core_failed"; default_runtime?: RuntimeName }
export interface RuntimeHealth { runtime?: RuntimeName; herdr?: { version: string; runtime?: "herdr-core"; restore_screen?: true }; herdr_core?: HerdrCoreFacts; herdr_runtime?: HerdrRuntimeFacts }
