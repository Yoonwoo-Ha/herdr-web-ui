import { expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { goesAlone, plainly } from "./allows.ts";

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
  const all = realpathSync(mkdtempSync(join(os.tmpdir(), "allows-"))), folder = (name: string): string => { mkdirSync(join(all, name), { recursive: true }); return join(all, name); };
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
  expect(["cat chat_history.ts", "echo a.b_historyx", "echo monkey"].map((command) => runs(command, "all"))).toEqual([true, true, true]);
  for (const place of ["/x/OVIS/a", "/x//ovis/a", "/x/a/../ovis", "/a b/../x/ovis/a"]) expect([alone("Write", { file_path: place }, "all"), runs(`cat '${place}'`, "all"), alone("WebSearch", { query: place }, "all")]).toEqual([false, false, false]);
  expect(alone("NotebookEdit", { file_path: "/a", notebook_path: "/shop/.env" }, "all")).toBe(false);
  expect(alone("WebSearch", { query: `${os.homedir()}/.config/a b/../gh/hosts.yml` }, "all")).toBe(false);
  expect([alone("Write", { file_path: "/shop/.env" }, "all"), alone("AskUserQuestion", { questions: [] }, "all")]).toEqual([false, false]);
  expect(goesAlone("all", { tool: "Bash", input: { command: "cat ~/state/a" } }, MEMORY, [`${os.homedir()}/state`])).toBeNull();
});
