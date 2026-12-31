import { expect, it } from "bun:test";
import { isSecret } from "./secrets.ts";

const is = (path: string): boolean => isSecret(path.split("/"));

it("knows the sign-in of every account of a program, and its copies", () => {
  for (const path of ["home/.gemini/oauth_creds.json", "home/.codex-work/auth.json", "home/.codex_b/auth.json.bak", "home/.CODEX-work/Auth.json", "home/.claude-work/.credentials.json", "elsewhere/.credentials.json", "home/.claude/.credentials.json~", "home/.codex-work/auth.json.bak-20261102-old", "home/.grok/auth.json", "home/.config/codex/auth.json", "home/.config/github-copilot/apps.json", "home/.gemini/jetski-standalone-oauth-token", "home/.omo/agent/auth.json", "home/.pi/agent/auth.json", "home/.local/share/opencode/auth.json", "home/.hermes/auth.json", "home/.hermes/profiles/work/auth.json", "C:/Users/me/AppData/Local/hermes/auth.json", "home/.senpi/agent/auth.json",
    "home/.local/share/devin/credentials.toml", "C:/Users/me/AppData/Roaming/devin/credentials.toml", "home/.kimi-code/credentials/kimi-code.json", "elsewhere/credentials/kimi-code-env-0123456789abcdef.json", "home/.config/gh/hosts.yml", "C:/Users/me/AppData/Roaming/GitHub CLI/hosts.yml",
    "home/.dsh/.credentials.yaml", "home/.dsh/deepseek-api-key", "home/.gemini/antigravity-cli/antigravity-oauth-token", "shop/.env.local", "shop/.git/config", "shop/tls.key"]) expect([path, is(path)]).toEqual([path, true]);
});

it("leaves a project's own files open", () => {
  for (const path of ["shop/auth.json", "shop/src/oauth_creds.json.ts", "shop/fixtures/.credentials.json.example", "shop/.claude-plugin/auth.json", "shop/.codex-plugin/auth.json", "shop/hosts.json", "shop/locales/auth.json", "shop/opencode/auth.json", "shop/.claude-plugin/plugin.json", "home/.codex-work/config.toml", "home/.gemini/GEMINI.md", "shop/credentials.json", "shop/oauth_creds.ts", "shop/models.json", "shop/config", "shop/hermes/auth.json", "home/.hermes/config.yaml", "home/.hermes/skills/auth.json", "shop/hosts.yml", "shop/credentials.toml",
    "home/.config/devin/config.json", "home/.kimi-code/config.toml", "shop/kimi-code.json", "home/.config/gh/config.yml", "home/.dsh/cordis.patch.yml", "shop/credentials.yaml", "shop/deepseek-api-key.md"]) expect([path, is(path)]).toEqual([path, false]);
});
