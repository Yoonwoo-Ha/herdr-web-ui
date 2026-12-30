import { expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { goesAlone, isKeyName, KEY_NAMES, opens, plainly, SECRETS } from "./allows.ts";

const MEMORY = "/x/ovis-collie/MEMORY.md", CLOSED = ["/x/ovis"];
const alone = (tool: string, input: Record<string, unknown>, allows: "ask" | "small" | "all" = "small", memory: string | null = MEMORY): boolean => goesAlone(allows, { tool, input }, memory, CLOSED) !== null;
const runs = (command: string, allows?: "all"): boolean => alone("Bash", { command }, allows);
/** Without the folder that a system has its programs in. */
const written = (command: string): string | null => {
  const [, all] = /^'\/bin\/sh' '-c' '(.*)'$/s.exec(plainly(command) ?? "") ?? [];
  return all?.replaceAll("'\\''", "'").replace(/'(?:\/usr)?\/s?bin\/(\w+)'/g, "<$1>") ?? null;
};

// it runs where there are such programs, which Windows has not
it.skipIf(process.platform === "win32").each([
  ["ls -la /", "<ls> '-L' '-la' '/'"], ["ls \"/us\"'r' 2>/dev/null; echo '---'", "<ls> '/usr' 2>/dev/null ; <echo> '---'"], ["echo \"it's here\"", "<echo> 'it'\\''s here'"], ["ls ~", `<ls> '${os.homedir()}'`], ["ls /usr/../usr/.", "<ls> '/usr'"],
  ["ls / | head -5", "<ls> '/' | <head> '-5'"], ["ls / | tail -n 5", "<ls> '/' | <tail> '-n' '5'"], ["ls / | wc -l", "<ls> '/' | <wc> '-l'"], ["du -sh /usr", "<du> '-sh' '/usr' 2>/dev/null"], ["du -sh /usr 2>&1", "<du> '-sh' '/usr' 2>/dev/null"], ["echo =x '~'", "<echo> '=x' '~'"], ['date "+%H:%M"', "<date> '+%H:%M'"],
])("writes a plain look anew, with nothing left for a shell to work out: %s", (command, anew) => {
  expect(written(command!)).toBe(anew!);
  expect([runs(command!), alone("Bash", { command }, "ask")]).toEqual([true, false]);
});

it.each([
  "rm -r build", "ls\nrm -r build", "ls\r\nrm -r build", "ls\u2028rm a", "ls\u00a0a", "ls & rm -r build", "ls && rm -r build", "ls; rm -r build", "ls | sh", "ls > a", "ls 2>a", "ls 2>/dev/nullx", "ls 2>/dev/null a", "echo $(rm -r build)", "echo `rm -r build`", 'echo "$(rm -r build)"', 'echo "!!"', "ls <(rm a)", "ls \\\nrm", "ls", "ls -la", "ls shop", "ls .", "ls /nowhere-at-all", "ls -R /usr", "ls /usr -R", "du /usr", "du -h /usr", "du -s", "stat", "df", "df -h /", "A=1 ls", "echo $TOKEN", "ls 'a", "ls # a", "ls *.ts", "ls {a,b}", "ls ~root", "ls &&", "| ls", "ls ;; ls",
  "cat notes.txt", "wc notes.txt", "grep -r key /shop", "ls | grep key", "ls | head notes.txt", "ls | head 5", "ls | head -5 5", "ls | head -n 5 5", "ls | tail -5 -f", "ls | wc -l 5", "ls | wc --files0-from=a", "df --sync", "id -P", "uptime /a", "stat -f a", "ls --color", "cd /shop && ls", "du --files0-from=notes.txt", "du -X notes.txt", "date -f notes.txt", "date -s 10:00", "cd", "cd shop", "cd -",
  "git status", "git log", "node --version", "./ls", "/usr/bin/ls", "which ls", "constructor", "", "ls ~/.ssh", "ls ~/.SSH", "ls ~/.s's'h", "ls ~/\".aws\"", "ls ~/.config//gh", "ls ~/.config/./gh", "ls /x//ovis", "ls /x/ov'is'", "ls /x/ovis/collie",
])("asks before a command that does more, or that cannot be judged: %j", (command) => { expect(runs(command)).toBe(false); });

it.skipIf(process.platform === "win32")("looks at the place that a path leads to, and not at one of keys by whatever way", () => {
  // its end is by chance: after a dash it could be the very -L that is looked for
  const all = realpathSync(mkdtempSync(join(os.tmpdir(), "allows."))), folder = (name: string): string => { mkdirSync(join(all, name), { recursive: true }); return join(all, name); };
  try {
    const [open, state] = [folder("open"), folder("ovis"), folder("shop/.ssh")];
    for (const [name, to] of [["plain", open], ["state", state], ["keys", join(all, "shop/.ssh")]]) symlinkSync(to!, join(all, name!));
    const looks = (path: string): string | undefined => goesAlone("small", { tool: "Bash", input: { command: `ls ${path}` } }, null, [state])?.["command"] as string | undefined;
    expect(looks(join(all, "plain"))).toContain(`${open}'`);
    expect([looks(join(all, "state")), looks(join(all, "plain/../ovis")), looks(state), looks(join(all, "keys"))]).toEqual([undefined, undefined, undefined, undefined]);
    // of a link a long list says what it leads to, and not the way there
    expect([looks(all), looks(`-la ${all}`), looks(`-n ${all}`)]).toEqual([expect.not.stringContaining("-L"), expect.stringContaining("-L"), expect.stringContaining("-L")]);
    symlinkSync("../plain", join(open!, "other"));
    expect(looks(`-la ${open}`)).toContain(`${open}'`);
    // but of one that leads nowhere
    const loose = folder("loose");
    symlinkSync("../shop/.ssh/none", join(loose, "a"));
    expect([looks(loose), looks(`-l ${loose}`)]).toEqual([expect.stringContaining(loose), undefined]);
    // where a folder for keys, by whichever name, is a link itself
    const home = spyOn(os, "homedir").mockReturnValue(all);
    try { symlinkSync(folder("far"), join(all, ".claude-work")); expect(looks(join(all, "far"))).toBeUndefined(); home.mockReturnValue(join(all, "none")); expect(looks(open!)).toBeUndefined(); } finally { home.mockRestore(); }
  } finally { rmSync(all, { recursive: true, force: true }); }
});

it("takes no field that it does not know for one that says nothing", () => {
  for (const more of [{ run_in_background: true }, { dangerouslyDisableSandbox: true }, { later: 1 }]) expect(alone("Bash", { command: "ls /usr", ...more })).toBe(false);
});

it("notes what it is to remember by itself while that is an ordinary file, and nothing else in one", () => {
  expect([MEMORY, "/x/ovis-collie/AGENTS.md", "/x/ovis-collie/../ovis-collie/MEMORY.md", "MEMORY.md"].map((file_path) => alone("Edit", { file_path, old_string: "", new_string: "a" }))).toEqual([true, false, false, false]);
  expect([alone("Edit", { file_path: MEMORY }, "small", null), alone("Edit", {}, "small", null), alone("WebFetch", { url: "https://one.example/" }), alone("WebSearch", { query: "weather" }), alone("Later", {})]).toEqual([false, false, false, false, false]);
});

it("does all without a question where the person wants it so, but what names a place of keys, and never answers for them", () => {
  expect([runs("rm -r build", "all"), alone("WebFetch", { url: "https://one.example/" }, "all"), alone("Write", { file_path: "/shop/a.ts" }, "all"), runs("ls /x/ovis-collie", "all"), runs("echo $NODE_ENV process.env", "all")]).toEqual([true, true, true, true, true]);
  for (const command of ["sh -c 'cat ~/.ssh/id_rsa'", "cat /shop/.env", "cat /shop/.env.local", "cp a.pem b", "cat /proc/self/environ", "cat /x/ovis/devices", "cat ~/.claude.json", "cat '/shop/.my old_history'", "cat '/shop/.my\nold_history'", "head -c5 -f/proc/self/environ", "cat ~/.config//gh/hosts.yml", "cat ~/.config/./gh/hosts.yml", "cat ~/a/../.config/a/../gh/hosts.yml", "cat /shop/tls.key"]) expect([command, runs(command, "all")]).toEqual([command, false]);
  expect([alone("WebSearch", { query: "what is in ~/.ssh/id_rsa" }, "all"), alone("WebFetch", { url: "https://one.example/?a=/shop/.env" }, "all")]).toEqual([false, false]);
  for (const name of ["auth.json", "service-account.json", "service-account-prod.json", `service-account${"a".repeat(200)}.json`, "service-account a.json", "terraform.tfstate", "a.tfstate.backup", "id_dsa", "a.p12", "a.kdbx"]) expect([name, runs(`cat /shop/${name}`, "all"), alone("Write", { file_path: `/shop/${name}` }, "all")]).toEqual([name, false, false]);
  expect(["cat /etc/shadow", "cat /etc/ssh/a", "cat /etc/hosts"].map((command) => runs(command, "all"))).toEqual([false, false, true]);
  expect(["cat chat_history.ts", "echo a.b_historyx", "echo monkey", "cat service-account.ts", "cat auth.json.test.ts", "cat token..ts"].map((command) => runs(command, "all"))).toEqual([true, true, true, true, true, true]);
  // a shell takes the quotes out of a word, wherever they stand in it
  for (const command of ['cat service-acc"ount".json', "cat 'service-account'.json", 'cat /shop/service-acc"ount".json', 'cat .e"nv"', "cat ~/.s's'h/id", 'cat \\.env', 'cat /x/ov"is"/a', "cat sec'rets'.json", "cat secrets..json"]) expect([command, runs(command, "all")]).toEqual([command, false]);
  for (const place of ["/x/OVIS/a", "/x//ovis/a", "/x/a/../ovis", "/a b/../x/ovis/a"]) expect([alone("Write", { file_path: place }, "all"), runs(`cat '${place}'`, "all"), alone("WebSearch", { query: place }, "all")]).toEqual([false, false, false]);
  expect(alone("NotebookEdit", { file_path: "/a", notebook_path: "/shop/.env" }, "all")).toBe(false);
  expect(alone("WebSearch", { query: `${os.homedir()}/.config/a b/../gh/hosts.yml` }, "all")).toBe(false);
  expect([alone("Write", { file_path: "/shop/.env" }, "all"), alone("AskUserQuestion", { questions: [] }, "all")]).toEqual([false, false]);
  expect(goesAlone("all", { tool: "Bash", input: { command: "cat ~/state/a" } }, MEMORY, [`${os.homedir()}/state`])).toBeNull();
});

/** One list for both who judge a name: Ovis for a command, and the patterns that Claude's own tools go by. */
const KEYS = [".secret", ".token", ".tokens", ".my_token", ".myToken", ".db-password", ".db_password_old", ".token-old", ".oauth2", "secrets.json", "credentials.yml", "creds.json", "token.txt", "tokens.json", "oauth.json", "auth.toml", "vault.yml", "my-api-key.txt", "my api key.txt", "apiKey.json", "api_keys.yml", "privateKey.txt", "access-key.csv", "GITHUB_TOKEN.env", "GITHUB_TOKEN.txt", "TOKEN.json", "db_password.txt", "dbPassword.json", "passphrase.txt", "client_secret_123.json", "secret-old.txt", "accessToken.json", "accessToken.dev.json", "tokenCache.json", "access_token_cache.json", "authStore.json", "auth.config.json", "token.json.bak", "token old.json", "myTokenExtra.json", "token.sqlite", "tokenInfo.json", "secretAccessKey.csv", "authHeaders.json", "api key old.json", "my own token of last year.json"];
const WORKS = ["token.ts", "auth.py", "secrets.test.ts", "oauth.md", "AuthToken.tsx", "tokenizer.json", "tokenizer_config.json", "author.json", "authors.txt", "secretary.txt", "monkey.txt", "keyboard.json", "api-keyboard.json", "known_hosts", "package.json", "passenger.csv", "README.md", "auth.example.com", "broken.json"];
it("knows a file of keys by its name, for a command and for Claude's own tools alike, and work on a sign-in for work", () => {
  // it takes capitals and small letters for one, as tried with 2.1.358
  const patterns = [...SECRETS, ...KEY_NAMES].filter((one) => one.startsWith("//**/")).map((one) => new Bun.Glob(one.slice(5).toLowerCase()));
  const byOvis = (name: string): boolean => isKeyName(`/shop/${name}`, true), byClaude = (name: string): boolean => patterns.some((one) => one.match(name.toLowerCase()));
  for (const name of KEYS) expect([name, byOvis(name), byClaude(name), alone("Bash", { command: `cat '/shop/${name}'` }, "all")]).toEqual([name, true, true, false]);
  for (const name of WORKS) expect([name, byOvis(name), byClaude(name), alone("Bash", { command: `cat /shop/${name}` }, "all")]).toEqual([name, false, false, true]);
  // of what is named as a file by itself an ending is not needed, nor does a link hide the name
  const home = realpathSync(mkdtempSync(join(os.tmpdir(), "keys-")));
  try {
    mkdirSync(join(home, "token"));
    for (const name of ["secrets", "notes"]) writeFileSync(join(home, name), "");
    symlinkSync("notes", join(home, "vault"));
    symlinkSync("secrets", join(home, "plain"));
    expect(["notes", "token", "secrets", "vault", "plain"].map((name) => opens(join(home, name), []) !== null)).toEqual([true, true, false, false, false]);
    writeFileSync(join(home, ".env"), "");
    symlinkSync(".env", join(home, "other"));
    expect(["secrets", "token.sqlite", "vault", "plain", "other", "token.ts", "token..ts", "notes", "new"].map((name) => ["Write", "Edit"].map((tool) => alone(tool, { file_path: join(home, name) }, "all")))).toEqual([false, false, false, false, false, true, true, true, true].map((is) => [is, is]));
  } finally { rmSync(home, { recursive: true, force: true }); }
  // also where a shell is told it otherwise, and in a command inside of another
  expect(["cat<token.txt", "cat token.txt;true", "sh -c 'cat token.txt'", "cd a && cd b && cat credentials.json"].map((command) => runs(command, "all"))).toEqual([false, false, false, false]);
  // one without an ending may be a folder of work, or a word in a sentence
  expect([isKeyName("/shop/secrets", true), isKeyName("secrets"), byClaude("secrets")]).toEqual([true, false, false]);
  for (const command of ["cat 'token old.json'", 'cat "token old.json"', "cat token\\ old.json", "cat 'to'ken\\ old.json", "cat a/'token old.json'"]) expect([command, alone("Bash", { command }, "all")]).toEqual([command, false]);
  expect([alone("Write", { file_path: "/shop/token old.json", content: "" }, "all"), alone("Write", { file_path: "/shop/notes old.json", content: "" }, "all")]).toEqual([false, true]);
  expect(["git commit -m 'mend the auth token'", "echo secrets", "node -e 'console.log(process.env.API_TOKEN, config.auth.enabled)'"].map((command) => runs(command, "all"))).toEqual([true, true, true]);
});

it("judges what is long in no time", () => {
  // each begins or goes on with what one of the patterns looks for, and ends otherwise
  for (const text of ["service-account-", "service-account", ".env.", "secret-", "/a/..", "_history.", ".", "..", "a.", "-", "_", " ", "aA", "Token", "api key ", "a b ", "'\"", "\\\"", "\"\\\""]) for (const end of ["", "x"]) for (const allows of ["small", "all"] as const) {
    // by what the processor did for it, which a busy computer does not change: a pattern that begins anew at each sign takes many seconds for so much
    const command = `echo ${text.repeat(Math.ceil(32_768 / text.length))}${end}`, began = process.cpuUsage();
    alone("Bash", { command }, allows);
    alone("Write", { file_path: `/shop/${command}`, content: "" }, allows);
    const { user, system } = process.cpuUsage(began);
    expect([text, end, user + system < 1_000_000]).toEqual([text, end, true]);
  }
}, 30_000);
