import { expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { withEnv, withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { AgentBrowser } from "./headless-page.ts";

it("refuses at once a browser that cannot be started, rather than waiting on it, and tries again for the next page", () => withTempDir("ovis-headless-", async (dir) => {
  const chrome = join(dir, "chrome");
  writeFileSync(chrome, "#!/bin/sh\n");
  chmodSync(chrome, 0o600);
  await withEnv({ OVIS_CHROME_PATH: chrome }, async () => {
    const profile = join(dir, "agent-browser");
    // a folder left open to others, by an earlier release or by hand
    mkdirSync(profile, { mode: 0o755 });
    chmodSync(profile, 0o755);
    const browser = new AgentBrowser(profile);
    const exits: string[] = [];
    const open = () => browser.openPage({ onFrame: () => undefined, onExit: () => exits.push("exit") }).then(() => null, (error: unknown) => error as Error & { cause?: { code?: string } });
    for (const failure of [await open(), await open()]) {
      expect(failure?.message).toBe("the browser could not be started (EACCES)");
      expect(failure?.cause?.code).toBe("EACCES");
    }
    expect(exits).toEqual([]);
    // the agent's sign-ins are this user's alone
    if (process.platform !== "win32") expect(statSync(profile).mode & 0o777).toBe(0o700);
  });
}));

/**
 * A browser as the launcher meets one, on the pipe Chrome speaks on (commands on its descriptor 3, answers on 4). As
 * Chrome on Linux was measured to do, it keeps a lock in its profile, which names the PC and its own process, and a
 * socket in a folder of the temp folder while it runs, takes both away when it is asked to close or its pipe ends, and
 * leaves both behind when a signal ends it. A lock an earlier one left gives way to its own, unless it names another
 * PC or a process that runs on this one: the browser then ends as it starts, with Chrome's code for a profile that
 * another browser has (21). It writes the arguments it was started with, what it found of an earlier browser as it
 * started, each call it heard and a SIGTERM to `heard.log` beside the profile. OVIS_FAKE_BROWSER: `no-sandbox` and
 * `leaves` end it as it starts, whatever lock is there; `hangs` keeps it running when it is asked to close or sent a
 * SIGTERM; a call's name ends it at that call, as a crash would.
 */
const FAKE_BROWSER = String.raw`
const { appendFileSync, createReadStream, mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync, writeSync } = require("node:fs");
const { hostname } = require("node:os");
const { dirname, join } = require("node:path");
const profile = process.argv.find((arg) => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
const how = process.env.OVIS_FAKE_BROWSER;
const note = (line) => appendFileSync(join(dirname(profile), "heard.log"), line + "\n");
const links = ["SingletonLock", "SingletonSocket", "SingletonCookie"];
note("args " + JSON.stringify(process.argv.slice(2)));
note("found " + JSON.stringify({ profile: readdirSync(profile).filter((name) => links.includes(name)), temp: readdirSync(process.env.TMPDIR) }));
if (how === "no-sandbox") { process.stderr.write("[1:1:FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox!\n"); process.exit(1); }
if (how === "leaves") process.exit(0);
const runs = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
let held = null;
try { held = readlinkSync(join(profile, "SingletonLock")); } catch {}
if (held !== null && (held.slice(0, held.lastIndexOf("-")) !== hostname() || runs(Number(held.slice(held.lastIndexOf("-") + 1))))) process.exit(21);
for (const name of links) rmSync(join(profile, name), { force: true });
const folder = mkdtempSync(join(process.env.TMPDIR, "org.chromium.Chromium."));
writeFileSync(join(folder, "SingletonSocket"), "");
symlinkSync("cookie", join(folder, "SingletonCookie"));
symlinkSync(hostname() + "-" + process.pid, join(profile, "SingletonLock"));
symlinkSync(join(folder, "SingletonSocket"), join(profile, "SingletonSocket"));
symlinkSync("cookie", join(profile, "SingletonCookie"));
const closed = () => {
  for (const name of links) rmSync(join(profile, name), { force: true });
  rmSync(folder, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGTERM", () => { note("SIGTERM"); if (how !== "hangs") process.exit(0); });
const answers = { "Target.createTarget": { targetId: "page-1" }, "Target.attachToTarget": { sessionId: "session-1" } };
let buffer = "";
const input = createReadStream(null, { fd: 3, encoding: "utf8" });
input.on("data", (chunk) => {
  buffer += chunk;
  for (let at = buffer.indexOf("\0"); at >= 0; at = buffer.indexOf("\0")) {
    const { id, method } = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    note(method);
    if (method === how) process.kill(process.pid, "SIGKILL");
    if (method === "Browser.close" && how === "hangs") continue;
    writeSync(4, JSON.stringify({ id, result: answers[method] ?? {} }) + "\0");
    if (method === "Browser.close") closed();
  }
});
input.on("end", closed);
`;

const EVENTS = { onFrame: () => undefined, onExit: () => undefined };
const LINKS = ["SingletonCookie", "SingletonLock", "SingletonSocket"];

interface Leftovers { profile: string[]; temp: string[] }

interface FakeBrowser {
  browser: AgentBrowser;
  /** what the profile and the temp folder hold of a browser now */
  left: () => Leftovers;
  /** what each browser found of an earlier one as it started, the first one first */
  found: () => Leftovers[];
  heard: () => string[];
  /** who has the profile, as its lock says */
  lock: () => string | null;
  /** puts another browser's lock on the profile, in place of the one that is there */
  hold: (theirs: string) => void;
  /** waits until the browser closed last is gone: the next start waits for it, and its own browser ends as it starts */
  gone: () => Promise<void>;
}

function withFakeBrowser(how: string, run: (fake: FakeBrowser) => Promise<void>): Promise<void> {
  return withTempDir("ovis-headless-", (dir) => {
    const chrome = join(dir, "chrome"), script = join(dir, "browser.js"), temp = join(dir, "tmp"), profile = join(dir, "agent-browser");
    writeFileSync(script, FAKE_BROWSER);
    // exec: the launcher's child is the browser itself, as Chrome's own launcher script makes it
    writeFileSync(chrome, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(chrome, 0o755);
    mkdirSync(temp);
    const log = join(dir, "heard.log"), lock = join(profile, "SingletonLock");
    const browser = new AgentBrowser(profile);
    const heard = (): string[] => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line !== "") : [];
    return withEnv({ OVIS_CHROME_PATH: chrome, OVIS_FAKE_BROWSER: how, TMPDIR: temp }, () => run({
      browser, heard,
      left: () => ({ profile: readdirSync(profile).filter((name) => LINKS.includes(name)).sort(), temp: readdirSync(temp) }),
      found: () => heard().filter((line) => line.startsWith("found ")).map((line) => JSON.parse(line.slice("found ".length)) as Leftovers),
      lock: () => { try { return readlinkSync(lock); } catch { return null; } },
      hold: (theirs) => { mkdirSync(profile, { recursive: true }); rmSync(lock, { force: true }); symlinkSync(theirs, lock); },
      gone: async () => {
        process.env["OVIS_FAKE_BROWSER"] = "leaves";
        await browser.openPage(EVENTS).catch(() => undefined);
      },
    }));
  });
}

it.skipIf(process.platform === "win32")("closes the browser over its pipe, with no signal, so that it leaves nothing in the profile or the temp folder for the next one", () => withFakeBrowser("", async ({ browser, left, found, heard, gone }) => {
  (await browser.openPage(EVENTS)).close();
  // the next browser starts once the one before it is gone: what it finds is what that one left
  const next = await browser.openPage(EVENTS);
  expect(found()[1]).toEqual({ profile: [], temp: [] });
  expect(heard().filter((line) => line === "Browser.close" || line === "SIGTERM")).toEqual(["Browser.close"]);
  next.close();
  await gone();
  expect(heard().filter((line) => line === "Browser.close" || line === "SIGTERM")).toEqual(["Browser.close", "Browser.close"]);
  expect(left()).toEqual({ profile: [], temp: [] });
}));

it.skipIf(process.platform === "win32")("takes away the lock and the socket folder a browser that ended on its own left behind, before it says that the page is gone", () => withFakeBrowser("Page.captureScreenshot", async ({ browser, left }) => {
  const exited = Promise.withResolvers<Leftovers>();
  const page = await browser.openPage({ onFrame: () => undefined, onExit: () => exited.resolve(left()) });
  expect(left().profile).toEqual(LINKS);
  await page.screenshot().catch(() => undefined);
  expect(await exited.promise).toEqual({ profile: [], temp: [] });
  page.close();
}));

for (const [whose, other] of [
  ["a browser of the same process number on another PC", (pid: number) => `another-pc-${pid}`],
  ["another process on this PC", (pid: number) => `${hostname()}-${pid + 1}`],
] as const) it.skipIf(process.platform === "win32")(`takes nothing away when its browser ends on a profile that ${whose} has taken`, () => withFakeBrowser("Page.captureScreenshot", async ({ browser, left, lock, hold }) => {
  const exited = Promise.withResolvers<Leftovers & { lock: string | null }>();
  const page = await browser.openPage({ onFrame: () => undefined, onExit: () => exited.resolve({ lock: lock(), ...left() }) });
  // by the time this browser ends, the lock on the profile is the other's, with the socket and the cookie beside it
  const theirs = other(Number(lock()?.split("-").at(-1)));
  hold(theirs);
  const held = { lock: theirs, ...left() };
  expect(held.profile).toEqual(LINKS);
  await page.screenshot().catch(() => undefined);
  expect(await exited.promise).toEqual(held);
  page.close();
}));

it.skipIf(process.platform === "win32")("kills a browser that does not close when it is asked to, once that one has had its time to, and takes away what it left", () => withFakeBrowser("hangs", async ({ browser, found, gone }) => {
  const page = await browser.openPage(EVENTS);
  const asked = performance.now();
  page.close();
  // the 5 s a browser has to close in, and twice as long again for a busy PC to hear of its end and start the next one
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => late.reject(new Error("the browser that does not close is still there after 15 s")), 15_000);
  await Promise.race([gone(), late.promise]).finally(() => clearTimeout(timer));
  // it had its time to write its profile out
  expect(performance.now() - asked).toBeGreaterThanOrEqual(4_000);
  expect(found()[1]).toEqual({ profile: [], temp: [] });
}), 30_000);

it.skipIf(process.platform !== "linux")("starts Chrome on Linux with a key of its own for the profile's cookies, never waiting on the desktop keyring", () => withFakeBrowser("", async ({ browser, heard, gone }) => {
  (await browser.openPage(EVENTS)).close();
  await gone();
  const started = heard().filter((line) => line.startsWith("args ")).map((line) => JSON.parse(line.slice("args ".length)) as string[]);
  expect(started.length).toBeGreaterThan(0);
  for (const args of started) expect(args).toContain("--password-store=basic");
}));

it.skipIf(process.platform === "win32")("names the setting that runs the browser without a sandbox where Chrome said it has none", () => withFakeBrowser("no-sandbox", async ({ browser }) => {
  const failure = await browser.openPage(EVENTS).then(() => null, (error: unknown) => error as Error);
  expect(failure?.message).toContain("OVIS_BROWSER_NO_SANDBOX=1");
}));

for (const [whose, theirs] of [
  ["a browser on another PC", "another-pc-4242"],
  ["a process that runs on this PC", `${hostname()}-${process.pid}`],
] as const) it.skipIf(process.platform === "win32")(`names the lock of ${whose} where Chrome left the profile to it, and leaves that lock there`, () => withFakeBrowser("", async ({ browser, lock, hold }) => {
  hold(theirs);
  const failure = await browser.openPage(EVENTS).then(() => null, (error: unknown) => error as Error);
  expect(failure?.message).toContain(theirs);
  expect(lock()).toBe(theirs);
}));

it.skipIf(process.platform === "win32")("does not blame a lock that lies on the profile for a start that failed for another reason", () => withFakeBrowser("leaves", async ({ browser, lock, hold }) => {
  hold("another-pc-4242");
  const failure = await browser.openPage(EVENTS).then(() => null, (error: unknown) => error as Error);
  expect(failure).toBeInstanceOf(Error);
  expect(failure?.message).not.toContain("another-pc-4242");
  expect(lock()).toBe("another-pc-4242");
}));
