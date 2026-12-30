import { afterAll, afterEach, beforeAll, beforeEach, expect, it, type Mock, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Limits } from "./agent.ts";
import { limits as claude } from "./claude/limits.ts";
import { limits as codex } from "./codex/limits.ts";
import { limits as cursor } from "./cursor/limits.ts";

const root = mkdtempSync(join(tmpdir(), "keychain-")), kept = { ...process.env }, platform = process.platform, spawn = Bun.spawn;
const token = (claims: object): string => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
/** Those that keep their sign-in in the keychain of a Mac: by which name, and as what. */
const AGENTS: Record<string, { limits: Limits; name: string; item: (key: string) => string }> = {
  claude: { limits: claude, name: "Claude Code-credentials", item: (key) => JSON.stringify({ claudeAiOauth: { accessToken: key, subscriptionType: "max" } }) },
  codex: { limits: codex, name: "Codex Auth", item: (key) => JSON.stringify({ tokens: { access_token: token({ key, "https://api.openai.com/auth": { chatgpt_account_user_id: "me__shop" }, "https://api.openai.com/profile": { email: "me@example.com" } }) } }) },
  cursor: { limits: cursor, name: "cursor-access-token", item: (key) => token({ sub: "auth0|me", key }) },
};

/** The Mac: what is in the login keychain, whether Ovis runs in the desktop session, and whether anybody is signed in there; `asks`: macOS asks them first whether it may be told. */
let mac: { items: ReadonlyMap<string, string>; inside: boolean; desktop: boolean; asks?: true }, spawned: Mock<typeof Bun.spawn>, jobs: string[], begun: number;
/** What `security` answers there: it tells nobody outside of the desktop session more than that there is such an item. */
function security([, , , name]: readonly string[], inside: boolean): { text: string; code: number } {
  const item = mac.items.get(name!);
  return item === undefined ? { text: "", code: 44 } : inside ? { text: `${item}\n`, code: 0 } : { text: "", code: 36 };
}
beforeAll(() => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME"]) delete process.env[name];
  process.env["HOME"] = root;
  mkdirSync(join(root, ".claude"));
  writeFileSync(join(root, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "one", emailAddress: "one@example.com" } }));
});
afterAll(() => { Object.defineProperty(process, "platform", { value: platform }); Object.assign(process.env, kept); rmSync(root, { recursive: true, force: true }); });
beforeEach(() => {
  [jobs, begun] = [[], 0];
  spawned = spyOn(Bun, "spawn").mockImplementation(((argv: string[], how: object) => {
    const ends = (code: number, text = "") => ({ stdout: new Response(text).body, exited: Promise.resolve(code), exitCode: code, signalCode: null, kill() {} }), [program, ...rest] = argv;
    if (program === "mkfifo") return spawn(argv, how);
    if (program === "/usr/bin/security") { const { text, code } = security(argv, mac.inside); return ends(code, text); }
    if (program !== "launchctl") throw new Error(`Nobody starts ${program} here`);
    const [what, where, plist] = rest;
    if (what === "bootout") { jobs = jobs.filter((job) => job !== where); return ends(0); }
    if (!mac.desktop || where !== `gui/${process.getuid!()}`) return ends(125);
    const job = readFileSync(plist!, "utf8"), words = (part: string): string[] => [...part.matchAll(/<string>([^<]*)<\/string>/g)].map(([, word]) => word!);
    jobs.push(`${where}/${words(/<key>Label<\/key>.*?<\/string>/s.exec(job)![0])[0]}`);
    begun += 1;
    if (!mac.asks) writeFileSync(words(/<key>StandardOutPath<\/key>.*?<\/string>/s.exec(job)![0])[0]!, security(words(/<array>.*<\/array>/s.exec(job)![0]), true).text);
    return ends(0);
  }) as never);
});
afterEach(() => { spawned.mockRestore(); });

const key = fc.string({ minLength: 1, maxLength: 60, unit: fc.constantFrom("a", "Z", "9", "-", "_", ".", "<", ">", "&", '"', "'", "\\", " ", "é", "한") });
const signedIn = fc.record({ claude: fc.option(key), codex: fc.option(key), cursor: fc.option(key) });

it.skipIf(platform === "win32")("finds the same accounts and keys in the keychain of a Mac wherever Ovis was started, as over SSH, and goes by what lies beside it where no way leads there (#255)", async () => {
  const beside = join(root, ".claude", ".credentials.json"), temp = process.env["TMPDIR"];
  await fc.assert(fc.asyncProperty(signedIn, fc.option(key), async (keys, file) => {
    // where Claude Code cannot write the keychain it renews this one alone
    if (file === null) rmSync(beside, { force: true }); else writeFileSync(beside, AGENTS["claude"]!.item(file));
    const items = new Map(Object.entries(AGENTS).flatMap(([id, { name, item }]) => { const key = keys[id as keyof typeof keys]; return key === null ? [] : [[name, item(key)] as const]; }));
    const told = async (): Promise<unknown[]> => await Promise.all(Object.values(AGENTS).map(async ({ limits }) => await Promise.all((await limits.accounts()).map(async (account) => [account.ids, account.name, await account.key()]))));
    mac = { items, inside: true, desktop: true };
    const inside = await told();
    mac = { items, inside: false, desktop: true };
    expect(await told()).toEqual(inside);
    // Claude Code writes down beside it who is signed in
    expect(inside.map((accounts) => (accounts as unknown[]).length)).toEqual([1, Number(keys.codex !== null), Number(keys.cursor !== null)]);
    // nothing of it is left behind
    expect(jobs).toEqual([]);
    mac = { items, inside: false, desktop: false };
    const without = await told();
    expect(without[0]).toMatchObject([[["claude:one"], "one@example.com", file === null ? { none: keys.claude === null ? "signed_out" : "locked" } : { key: file }]]);
    // without room for the pipe it is as if nobody were at the desktop
    mac = { items, inside: false, desktop: true };
    process.env["TMPDIR"] = join(root, "nowhere");
    try { expect(await told()).toEqual(without); } finally { if (temp === undefined) delete process.env["TMPDIR"]; else process.env["TMPDIR"] = temp; }
  }), { numRuns: 60, examples: [[{ claude: "key", codex: null, cursor: null }, null], [{ claude: null, codex: "key", cursor: "key" }, null], [{ claude: "key", codex: "key", cursor: "key" }, "renewed"]] });
  rmSync(beside, { force: true });
});

it.skipIf(platform === "win32")("says that the keychain is locked where nobody is at the desktop, whom macOS asks once an hour at most", async () => {
  // another account, whose item has a name of its own
  const home = join(root, ".claude-work");
  mkdirSync(home);
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "two", emailAddress: "two@example.com" } }));
  const other = (await claude.accounts()).find(({ name }) => name === "two@example.com")!, items = { get: () => AGENTS["claude"]!.item("key") } as unknown as Map<string, string>;
  mac = { items, inside: false, desktop: false };
  expect([await other.key(), begun]).toEqual([{ none: "locked" }, 0]);
  mac = { items, inside: false, desktop: true, asks: true };
  // the seconds that nobody answers are over at once
  const now = Date.now(), wait = setTimeout, clock = spyOn(Date, "now"), waits = spyOn(globalThis, "setTimeout").mockImplementation(((act: () => void) => wait(act, 1)) as never);
  try {
    for (const [minutes, times] of [[0, 1], [5, 1], [59, 1], [61, 2]] as const) {
      clock.mockImplementation(() => now + minutes * 60_000);
      expect([minutes, await other.key(), begun]).toEqual([minutes, { none: "locked" }, times]);
    }
  } finally { clock.mockRestore(); waits.mockRestore(); rmSync(home, { recursive: true }); }
});
