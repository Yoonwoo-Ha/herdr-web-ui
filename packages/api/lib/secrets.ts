/** What nobody opens by a tap, for this server's files and for those of the screens before it: one list, so that neither lags behind. */

/** Where programs keep their keys and records, in the person's own folder. */
export const KEYS = [".ssh", ".aws", ".gnupg", ".claude", ".codex", ".omo/agent"] as const;

const SECRET = /^(?:\.env(?:\..*)?|.*\.key|devices\.json)$/i;
/** A copy that a person or a program put beside a file: `.bak`, `.bak-20261102`, `.old`, `~`. */
const COPY = String.raw`(?:~|[.-](?:bak|backup|old|orig|save|tmp|\d)[^/]*)?$`;
/** The names under which programs keep a sign-in and nothing else does. */
const SIGN_IN = new RegExp(String.raw`^(?:oauth_creds\.json|\.credentials\.(?:json|yaml)|gemini-credentials\.json|(?:jetski-standalone|antigravity)-oauth-token|deepseek-api-key)${COPY}`, "i");
/** And where a file with a name like others is a sign-in, by the last folders on the way to it: in any other one it is a file like others. */
const PLACES = [
  // Codex and Claude Code have a folder for each account, as `.codex-work`; `.codex-plugin` is a project's. Hermes has one in its own for each profile
  String.raw`(?:\.(?:codex|claude)(?!-plugins?/)(?:[-_.][^/]*)?|\.config/codex|\.grok|\.(?:omo|senpi|pi)/agent|share/opencode|(?:\.|Local/)hermes(?:/profiles/[^/]+)?)/auth\.json`,
  String.raw`github-copilot/(?:hosts|apps)\.json`, String.raw`(?:gh|GitHub CLI)/hosts\.yml`, String.raw`devin/credentials\.toml`, String.raw`credentials/kimi-code(?:-env-[\da-f]+)?\.json`,
];
const ACCOUNT = new RegExp(`(?:^|/)(?:${PLACES.join("|")})${COPY}`, "i");

/** Whether the names of a path, from the first on, lead to what holds a secret wherever it lies. A remote's address in `.git/config` often has a token. */
export function isSecret(names: readonly string[]): boolean {
  return names.some((name) => SECRET.test(name)) || names.some((name, i) => name.toLowerCase() === ".git" && names[i + 1]?.toLowerCase() === "config")
    || SIGN_IN.test(names.at(-1) ?? "") || ACCOUNT.test(names.join("/"));
}
