/**
 * Tries a built app as its user does, by the windows that it shows:
 *
 *   first <app>             somebody with no Ovis yet: it is set up by one press, goes on without the app, is opened again, and
 *                           is replaced by that of a newer app while it runs
 *   gone                    after its removal nothing is left but settings and terminals
 *   left <old app>          somebody uses the app of 0.5, and quits it
 *   takes <app>             what that left goes on in this one, at the same address
 *   moves <old app> <file>  the app of 0.5 finds `<file>` as a newer one of itself, takes it, and all goes on in that
 *   updates <app> <file>    and so does this one
 *
 * It sets Ovis up for whoever runs it, with the service that starts it, so it runs only on a machine that is made for that
 * (CI). `<app>` is the program itself, and `<file>` what its updater fetches, beside the feed that was built with it.
 */
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { commandEnv, installedIn, placesOf, settingOf } from "../../cli/setup/places.ts";
import { startsAtSignIn } from "../../cli/setup/service.ts";
import { answers } from "../src/ovis.ts";

const [what, program, file] = process.argv.slice(2), places = placesOf();
/** Another one at each start: what an app has started, as the installer that replaces it on Windows, may hold its port a while longer. */
let devtools = 9455;
if (!process.env["CI"]) throw new Error("This sets Ovis up for the user who runs it, and takes it off again: only for a machine that is made for that (CI=1)");
const data = process.platform === "win32" ? join(process.env["APPDATA"]!, "Ovis") : join(homedir(), process.platform === "darwin" ? "Library/Application Support/Ovis" : ".config/Ovis");
/** Without a systemd of the user, as in a container, Ovis starts all the same but not at sign-in. */
const hasServices = process.platform !== "linux" || (Bun.which("systemctl") !== null && Bun.spawnSync(["systemctl", "--user", "show-environment"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0);

function check(is: boolean, what: string): void { if (!is) throw new Error(`NOT: ${what}`); console.log(`  ✓ ${what}`); }
async function until<T>(what: string, look: () => T | Promise<T>, ms = 60_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) {
    const is = await look();
    if (is) return is;
    if (Date.now() > end) throw new Error(`Not within ${ms / 1000} s: ${what}`);
    await Bun.sleep(150);
  }
}

interface Opened { browser: Browser; page: (is: (url: URL) => boolean, ms?: number) => Promise<Page>; quit: () => Promise<void> }
/** `feed`: where it looks for a newer one of itself, which it does not without. */
async function open(program: string, feed?: string): Promise<Opened> {
  const words = [program, `--remote-debugging-port=${++devtools}`, "--lang=en-US", ...feed ? ["--ignore-certificate-errors"] : []];
  const app = Bun.spawn(process.platform === "linux" && !process.env["DISPLAY"] ? ["xvfb-run", "-a", ...words] : words, { stdin: "ignore", stdout: "inherit", stderr: "inherit", env: { ...process.env, OVIS_TELEMETRY: "0", ...feed ? { OVIS_UPDATE_URL: feed } : { OVIS_UPDATES: "0" } } });
  const at = devtools, browser = await until("the app has a window", () => {
    if (app.exitCode !== null) throw new Error("NOT: the app stays open. Another one of it may run already");
    return chromium.connectOverCDP(`http://127.0.0.1:${at}`, { timeout: 5_000 }).catch(() => null);
  });
  const all = (): Page[] => browser.contexts().flatMap((context) => context.pages());
  return {
    browser,
    page: (is, ms) => until("a window at that page", () => all().find((page) => { try { return is(new URL(page.url())); } catch { return false; } }), ms),
    quit: async () => {
      // as its menu does: the app may take its time, and nothing of it is to be left
      await browser.newBrowserCDPSession().then((session) => session.send("Browser.close")).catch(() => {});
      await until("the app has quit", async () => app.exitCode !== null || app.signalCode !== null, 20_000);
      await browser.close().catch(() => {});
    },
  };
}
const isStart = (url: URL): boolean => url.pathname.endsWith("/start.html"), isTray = (url: URL): boolean => url.pathname === "/tray", isMain = (url: URL): boolean => url.protocol === "http:" && !isTray(url);
const head = async (page: Page, text: string): Promise<void> => { await page.getByRole("heading", { name: text }).waitFor({ timeout: 90_000 }); };

interface Place { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
/**
 * Where the small window of the tray stands on Windows, by that system's own word, as a page that is driven always calls itself visible.
 * `press`: the sign is pressed first, by the message that Windows sends an app for it: 0x201 is the left button, and 3 the first
 * sign of an Electron app (its notify_icon_host.cc).
 */
function small(press = false): Place | null {
  const user32 = ["IntPtr FindWindowEx(IntPtr parent, IntPtr after, string kind, string title)", "bool PostMessage(IntPtr window, uint message, IntPtr sign, IntPtr button)", "bool IsWindowVisible(IntPtr window)", "bool GetWindowRect(IntPtr window, [Out] int[] sides)"];
  const { exitCode, stdout, stderr } = Bun.spawnSync(["powershell", "-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference = 'Stop'
Add-Type -Namespace Ovis -Name Own -MemberDefinition '${user32.map((one) => `[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern ${one};`).join(" ")}'
$any = [NullString]::Value; $none = [IntPtr]::Zero
if ($${press}) { $signs = [Ovis.Own]::FindWindowEx($none, $none, 'Electron_NotifyIconHostWindow', $any); if ($signs -eq $none -or -not [Ovis.Own]::PostMessage($signs, 0x8001, [IntPtr]3, [IntPtr]0x201)) { throw 'no sign to press' }; Start-Sleep 1 }
$at = $none
while (($at = [Ovis.Own]::FindWindowEx($none, $at, 'Chrome_WidgetWin_1', $any)) -ne $none) { $sides = [int[]]::new(4); if ([Ovis.Own]::IsWindowVisible($at) -and [Ovis.Own]::GetWindowRect($at, $sides)) { $sides -join ' ' } }`], { windowsHide: true });
  if (exitCode !== 0) throw new Error(`Windows did not say: ${stdout.toString()}${stderr.toString()}`);
  const all = stdout.toString().trim().split(/\r?\n/).filter(Boolean).map((line) => line.split(" ").map(Number) as [number, number, number, number]);
  return all.map(([left, top, right, bottom]) => ({ x: left, y: top, width: right - left, height: bottom - top })).find(({ width }) => width < 400) ?? null;
}

async function first(program: string): Promise<void> {
  check(installedIn(places) === null, "this machine has no Ovis yet");
  let app = await open(program), start = await app.page(isStart);
  await head(start, "Where do you want to work?");
  let from = performance.now();
  await start.getByRole("button", { name: /^This computer/ }).click();
  await head(start, "Ready");
  check(true, `Ovis is set up by one press, in ${((performance.now() - from) / 1000).toFixed(1)} s`);
  check(await start.locator("li.is").count() === (hasServices ? 2 : 1), `it says ${hasServices ? "that it starts at sign-in" : "that it does not start at sign-in here"}`);
  check((startsAtSignIn(places) === "yes") === hasServices, "and that is so");
  await start.getByRole("button", { name: "Get started" }).click();
  const main = await app.page(isMain), tray = await app.page(isTray), url = new URL(main.url()).origin;
  check(new URL(main.url()).pathname === "/new", "it leads to new work, as nothing is open yet");
  const has = (page: Page): Promise<string | undefined> => page.evaluate(() => (globalThis as { ovisApp?: { window: string } }).ovisApp?.window);
  check(await has(main) === "main" && await has(tray) === "tray", "its pages know the app");
  await tray.getByRole("button", { name: "Open Ovis" }).waitFor({ state: "attached" });
  await tray.getByRole("switch").waitFor({ state: "attached", timeout: 15_000 }).catch(() => { console.log("  (nothing here keeps this machine awake)"); });
  check(true, "the small window of the tray is drawn");
  if (process.platform === "win32") {
    check(small() === null, "which nobody sees yet");
    const at = small(true), [right, bottom] = await tray.evaluate(() => [screen.width, screen.height] as const);
    check(at !== null && at.x >= 0 && at.y >= 0 && at.x + at.width <= right && at.y + at.height <= bottom, `a press on the sign shows it, on a screen of ${right} × ${bottom}: ${JSON.stringify(at)}`);
    check(small(true) === null, "and another puts it away");
  }
  await app.quit();
  check(await answers(url), "Ovis goes on without the app");
  from = performance.now();
  app = await open(program);
  await app.page(isMain);
  check(true, `the app opens it again in ${((performance.now() - from) / 1000).toFixed(1)} s, with no question`);
  await app.quit();
  check(installedIn(places)!.byApp, "the app knows this Ovis as its own");
  // from here on that Ovis says that it is an older one, as after an update of the app
  const { version } = installedIn(places)!, ran = pidOf(), manifest = join(places.ovis, "bin", "ovis-server.json"), core = settingOf(places, "OVIS_HC_BIN")!;
  const opened = Bun.spawnSync([core, "run", "--json", "--bg", "--no-parent", "--name", "goes-on", "--cwd", homedir(), ...process.platform === "win32" ? ["cmd.exe"] : ["sh"]]);
  check(opened.exitCode === 0, `somebody works in a terminal${opened.exitCode === 0 ? "" : `: ${opened.stdout.toString()}${opened.stderr.toString()}`}`);
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")) as object, version: "0.0.1" }));
  from = performance.now();
  app = await open(program);
  check(new URL((await app.page(isMain)).url()).origin === url, `a newer app brings its Ovis in the place of an older one that runs, at the same address, in ${((performance.now() - from) / 1000).toFixed(1)} s`);
  check(installedIn(places)!.version === version && ![ran, undefined].includes(pidOf()), "and it is that one which runs now");
  check(Bun.spawnSync([core, "ls", "--json"]).stdout.toString().includes('"goes-on"'), "while the terminal goes on");
  await app.quit();
}
/** The process of the Ovis that runs, as `ovis status` says it. */
function pidOf(): string | undefined {
  const { server, onCore } = installedIn(places)!;
  return /\(pid (\d+)\)/.exec(Bun.spawnSync([server, "plugin", "status"], { env: { ...process.env, ...commandEnv(places, onCore) }, windowsHide: true }).stdout.toString())?.[1];
}

const saved = (): { port?: number; server?: { pid?: number } | null } => { try { return JSON.parse(readFileSync(join(data, "desktop.json"), "utf8")) as { port?: number }; } catch { return {}; } };
async function left(old: string): Promise<void> {
  const app = await open(old), port = await until("the former app has its Ovis up", () => saved().server?.pid ? saved().port : undefined, 90_000);
  await until("which answers", () => answers(`http://127.0.0.1:${port}`));
  await app.quit();
  await until("which has ended with it", async () => !await answers(`http://127.0.0.1:${port}`), 20_000);
  check(installedIn(places) === null, `the former app had an Ovis of its own, at ${port}, and installed none`);
}

async function isAt(app: Opened, port: number | undefined): Promise<void> {
  check(new URL((await app.page(isMain)).url()).port === String(port), `it goes on at the same address, ${port}, by which a page keeps who is signed in`);
  await app.quit();
  check(readFileSync(join(data, "handed-on"), "utf8").trim() === "app" && readFileSync(join(places.settings, "env"), "utf8").includes(join("Ovis", "server").replaceAll("\\", "\\")), "with the state of the former app where it stood");
}
async function takes(program: string): Promise<void> {
  const { port } = saved(), app = await open(program), start = await app.page(isStart);
  await head(start, "Everything is as you left it");
  await start.getByRole("button", { name: "Get started" }).click();
  await isAt(app, port);
}

/** Offers `file` as GitHub does the latest release, by the feed that was built beside it but for its version: no app is newer than this one. */
function offers(file: string): { url: string; sent: () => number; end: () => void } {
  const folder = dirname(file), of = mkdtempSync(join(tmpdir(), "ovis-feed-")), key = join(of, "key.pem"), cert = join(of, "cert.pem");
  const made = Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1", "-keyout", key, "-out", cert]);
  if (made.exitCode !== 0) throw new Error(`openssl made no certificate: ${made.stderr.toString()}`);
  let sent = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 120, tls: { key: Bun.file(key), cert: Bun.file(cert) }, fetch: ({ url, headers }) => {
    const path = join(folder, basename(new URL(url).pathname)), range = headers.get("range"), [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range ?? "") ?? [];
    if (!existsSync(path)) return new Response(null, { status: 404 });
    if (path.endsWith(".yml")) return Response.json({ ...Bun.YAML.parse(readFileSync(path, "utf8")) as object, version: NEWER });
    // one part of a file at a time, as there
    if (range && from === undefined) return new Response(null, { status: 501 });
    const part = Bun.file(path).slice(Number(from ?? 0), to === undefined ? undefined : Number(to) + 1);
    sent += part.size;
    return new Response(part, { status: range ? 206 : 200, headers: { "accept-ranges": "bytes", ...range && { "content-range": `bytes ${from}-${to}/${statSync(path).size}` } } });
  } });
  return { url: server.url.href, sent: () => sent, end: () => { void server.stop(true); } };
}
const NEWER = "99.0.0";

/** How often this app has begun, by its own word. One that another one starts opens no port for a trial. */
const begun = (): number => { try { return readFileSync(join(data, "logs", "app.log"), "utf8").split(" Ovis app ").length - 1; } catch { return 0; } };
/** That one has begun, has Ovis up, and is ended again. */
async function follows(before: number, url: string, isUp: () => boolean = () => true): Promise<void> {
  await until("the newer app has begun", () => begun() > before, 180_000);
  await until("and has Ovis up", async () => isUp() && await answers(url), 90_000);
  const name = process.platform === "linux" ? "ovis" : "Ovis", windows = process.platform === "win32";
  await until("and ends", () => {
    Bun.spawnSync(windows ? ["taskkill", "/F", "/IM", `${name}.exe`] : ["pkill", "-x", name], { stdout: "ignore", stderr: "ignore" });
    return windows ? !Bun.spawnSync(["tasklist", "/NH", "/FI", `IMAGENAME eq ${name}.exe`]).stdout.toString().includes(name) : Bun.spawnSync(["pgrep", "-x", name]).exitCode !== 0;
  }, 20_000);
}

async function moves(old: string, file: string): Promise<void> {
  const offer = offers(file), before = begun(), app = await open(old, offer.url), port = await until("the former app has its Ovis up", () => saved().server?.pid ? saved().port : undefined, 90_000), page = await app.page(isMain);
  type Former = { ovisUpdate: { state(): Promise<{ phase: string }>; install(): Promise<void> } };
  await until("the former app holds the newer one", () => page.evaluate(async () => (await (globalThis as unknown as Former).ovisUpdate.state()).phase === "ready").catch(() => false), 240_000);
  check(true, "the former app finds this one by itself");
  await page.evaluate(() => { setTimeout(() => { void (globalThis as unknown as Former).ovisUpdate.install(); }, 200); });
  await follows(before, `http://127.0.0.1:${port}`, () => existsSync(join(data, "handed-on")));
  offer.end();
  check(true, "and by one press this one is there instead");
  await isAt(await open(old), port);
}

async function updates(program: string, file: string): Promise<void> {
  const offer = offers(file), before = begun(), stood = statSync(program), app = await open(program, offer.url), url = new URL((await app.page(isMain)).url()).origin, tray = await app.page(isTray);
  const button = tray.getByRole("button", { name: `Restart to update to ${NEWER}` });
  await button.waitFor({ state: "attached", timeout: 240_000 });
  // a Mac holds what it once fetched against it, and nothing of what somebody brought themselves; a .deb comes whole
  check(process.platform === "darwin" || file.endsWith(".deb") || offer.sent() < statSync(file).size / 2, `it finds a newer one, and fetches ${(offer.sent() / 1e6).toFixed(1)} MB of its ${(statSync(file).size / 1e6).toFixed(0)}`);
  await button.evaluate((one) => { setTimeout(() => (one as HTMLElement).click(), 200); });
  await follows(before + 1, url);
  offer.end();
  const stands = statSync(program);
  check(stands.ino !== stood.ino || stands.birthtimeMs !== stood.birthtimeMs, "by one press that one is there instead");
  const again = await open(program);
  check(new URL((await again.page(isMain)).url()).origin === url, "and opens the same Ovis");
  await again.quit();
}

async function gone(): Promise<void> {
  // the removal of Windows goes on for a while from a copy of itself
  await until("Ovis is gone", () => installedIn(places) === null && !existsSync(join(places.ovis, "releases")) && startsAtSignIn(places) === "no", 90_000);
  check(true, "no Ovis is installed any more, none of its programs is left, and nothing starts it at sign-in");
  check(existsSync(join(places.settings, "env")), "its settings stay");
}

console.log([what, program, file].filter(Boolean).join(" "));
const alone = { first, left, takes }[what ?? ""], offered = { moves, updates }[what ?? ""];
if (what === "gone") await gone();
else if (alone && program) await alone(program);
else if (offered && program && file) await offered(program, file);
else throw new Error("usage: bun scripts/e2e.ts <first|left|takes> <app>, <moves|updates> <app> <file>, or gone");
process.exit(0);
