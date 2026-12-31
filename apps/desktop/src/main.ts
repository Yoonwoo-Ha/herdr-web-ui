/**
 * The desktop app: a window for the one Ovis of this PC, a sign in the tray and the alerts, and the way Ovis comes to a PC
 * without a terminal. Ovis runs apart from it and goes on without it.
 */
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, type BrowserWindowConstructorOptions, dialog, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, Menu, type MenuItemConstructorOptions, nativeTheme, powerMonitor, screen, session, shell, type WebPreferences } from "electron";
import { APP_AGENT } from "../../../packages/wire/desktop-app.ts";
import { placesOf } from "../../cli/setup/places.ts";
import { Alerts, alertOf } from "./alerts.ts";
import { extractedAppDir, othersRunFrom } from "./appimage.ts";
import { childEnv } from "./child-env.ts";
import { leadsTo, LINK_SCHEME, linkIn, placeIn } from "./links.ts";
import { opensAtLogin, openAtLogin } from "./login-item.ts";
import { answers, carriedIn, takeOff } from "./ovis.ts";
import { HOSTED, Pages } from "./pages.ts";
import { rendererGone } from "./renderer-gone.ts";
import { SignIn } from "./sign-in.ts";
import { Start } from "./start.ts";
import { hasTray, Sign } from "./tray.ts";
import { Updates } from "./updates.ts";
import { isPress, type View } from "./view.ts";
import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, readWindowBounds, resolveWindowBounds, WINDOW_BOUNDS_FILE, type WindowBounds, writeWindowBounds } from "./window-bounds.ts";
import { languageOf, type Words, wordsIn } from "./words.ts";

/** Whoever has not touched anything for this long does not look either. */
const AWAY_S = 120;
/** The app begins in the tray, as at sign-in. */
const HIDDEN = "--hidden";

const env = childEnv(process.env), folder = app.getPath("userData"), logFile = join(folder, "logs", "app.log");
const own = join(app.getAppPath(), "out"), icon = join(own, "icon.png"), startPage = pathToFileURL(join(app.getAppPath(), "renderer", "start.html")).href;
const carries = carriedIn(join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "stage"), "carried"));
const words = (): Words => wordsIn(languageOf(app.getLocale()));

function log(line: string): void {
  console.log(line);
  try {
    mkdirSync(join(folder, "logs"), { recursive: true });
    if ((statSync(logFile, { throwIfNoEntry: false })?.size ?? 0) > 1_000_000) renameSync(logFile, `${logFile}.1`);
    appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
  } catch (error) { console.error(`Writing ${logFile} failed: ${String(error)}`); }
}

const pages = new Pages(words);
const webPreferences: WebPreferences = { preload: join(own, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false,
  // what Chromium asks Google for on the other systems comes with a Mac
  spellcheck: process.platform === "darwin" };
/** A window that a page opens beside its own. */
const beside: BrowserWindowConstructorOptions = { autoHideMenuBar: true, webPreferences };
/** The app's own page is the only file that it ever shows: a window that is led to another one is stopped (pages.ts). By its whole address it would not be known where the folder has a sign in its name that Chromium writes otherwise. */
const isStart = (url: string): boolean => url.startsWith("file:");
/** That of the app's own page (renderer/start.css). */
const background = (): string => nativeTheme.shouldUseDarkColors ? "#1b1e24" : "#f3f5f8";

let main: BrowserWindow | null = null, quits = false, view: View = { is: "opening" };
/** The page of Ovis that the window is for, once there is one: `here` of this PC. */
let ovis: { readonly url: string; readonly here: boolean } | null = null;
/** Where an alert or a link leads, until a page is there to be told. */
let wanted: string | null = null;

const sign = new Sign({
  folder: own, words, look: webPreferences, open: () => show(), quits: () => quits, log, items: trayItems,
  made: (window) => { pages.keep(window.webContents, beside); window.webContents.on("dom-ready", () => { window.webContents.send("ovis:update", updates.ready); }); },
});
const alerts = new Alerts(icon, (open) => show(open));
const signIn = new SignIn((page) => pages.outside(page), () => words().back);
const updates = new Updates(log, (version) => { sign.window?.webContents.send("ovis:update", version); sign.renew(); if (version !== null && !sign.window) void alerts.show({ tag: "update", title: words().updateReady(version), text: words().updateNote, open: "/", silent: true }); }, () => { quits = true; });
const start = new Start(placesOf(env), folder, carries, env, {
  view: (now) => { view = now; ovis = null; tellView(); },
  ovis: (url, here, at) => {
    ovis = { url, here };
    pages.here = here ? url : null;
    if (here) sign.load(url); else sign.unload();
    if (main) load(main, at);
  },
  log, showLog: () => { shell.showItemInFolder(logFile); },
});

function tellView(): void {
  if (!main) return;
  if (isStart(main.webContents.getURL())) main.webContents.send("ovis:view", { language: languageOf(app.getLocale()), view }); else void main.loadURL(startPage);
}
/** Shows Ovis in the window, `at` a screen of it, or where somebody wanted to go before it was there. */
function load(window: BrowserWindow, at?: string): void {
  if (!ovis) { void window.loadURL(startPage); return; }
  const to = at ?? (ovis.here ? wanted : null);
  if (ovis.here) wanted = null;
  window.loadURL(placeIn(ovis.url, to)).catch(() => { /* did-fail-load */ });
}

/** Brings the window to the front, and `open` into it: an address of the screens of Ovis. */
function show(open?: string): void {
  if (!app.isReady()) { wanted = open ?? wanted; return; }
  sign.hide();
  if (open !== undefined) wanted = open;
  if (!main) { main = create(); load(main); } else {
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
    tell();
  }
  void wake();
}
/** Whoever comes to an Ovis that has ended has it started again. One that starts anew by itself, as after its own update, is back within moments. */
async function wake(): Promise<void> {
  const of = ovis;
  if (!of?.here) return;
  for (const wait of [0, 2_000, 3_000]) { await new Promise((next) => setTimeout(next, wait)); if (ovis !== of || await answers(of.url)) return; }
  log("Ovis does not answer, and is started again.");
  void start.begin();
}
/** The page that is there goes to it by itself, and keeps what somebody has begun in it. */
function tell(): void {
  if (wanted === null || !main || !ovis || main.webContents.isLoadingMainFrame() || !pages.isOvis(main.webContents.getURL())) return;
  main.webContents.send("ovis:open", wanted);
  wanted = null;
}

function create(): BrowserWindow {
  const boundsFile = join(folder, WINDOW_BOUNDS_FILE), left = readWindowBounds(boundsFile), before = resolveWindowBounds(left, screen.getAllDisplays().map(({ workArea }) => workArea));
  let color = left?.color;
  const window = new BrowserWindow({
    ...before.x !== undefined && before.y !== undefined && { x: before.x, y: before.y }, width: before.width, height: before.height, minWidth: MIN_WINDOW_WIDTH, minHeight: MIN_WINDOW_HEIGHT,
    title: "Ovis", show: false, backgroundColor: color ?? background(), autoHideMenuBar: true, webPreferences,
    ...process.platform === "darwin" ? { titleBarStyle: "hidden" as const, trafficLightPosition: { x: 10, y: 8 } } : { icon },
  });
  // hidden so far, it stays so: an Alt alone would show it and take the keys that follow, which are a terminal's
  window.setAutoHideMenuBar(false);
  // at once, in the colour of its page: a page that nobody sees may never say that it is drawn
  if (before.maximized) window.maximize();
  window.show();
  let saves: ReturnType<typeof setTimeout> | undefined;
  const save = (): void => {
    clearTimeout(saves);
    if (window.isDestroyed() || window.isMinimized()) return;
    const { x, y, width, height } = window.getNormalBounds();
    try { writeWindowBounds(boundsFile, { x, y, width, height, maximized: window.isMaximized(), ...color && { color } } satisfies WindowBounds); } catch (error) { log(`The place of the window was not kept: ${String(error)}`); }
  };
  const later = (): void => { clearTimeout(saves); saves = setTimeout(save, 300); };
  window.on("move", later);
  window.on("resize", later);
  window.on("close", (event) => {
    save();
    if (quits || !sign.isShown || ovis?.here !== false) return;
    // that of another PC goes on out of sight: no small window beside it brings the alerts
    event.preventDefault();
    hide(window);
    stays();
  });
  window.on("closed", () => { if (main === window) main = null; if (!quits) stays(); });
  for (const is of [true, false]) window.on(is ? "enter-full-screen" : "leave-full-screen" as "enter-full-screen", () => window.webContents.send("ovis:full-screen", is));
  const { webContents } = window;
  webContents.on("did-change-theme-color", (_event, now) => { if (now && ovis) { color = now.slice(0, 7); window.setBackgroundColor(color); } });
  pages.keep(webContents, beside);
  webContents.on("did-finish-load", () => { if (isStart(webContents.getURL())) tellView(); else tell(); });
  // Ovis does not answer: it is looked for from the beginning, which starts it again where it has ended
  webContents.on("did-fail-load", (_event, code, _what, url, isMain) => { if (isMain && code !== -3 && pages.isOvis(url)) { log(`A page of Ovis did not come (${code}).`); setTimeout(() => { if (main === window) if (ovis?.here) void start.begin(); else load(window); }, ovis?.here ? 500 : 5_000); } });
  /** Where it was on its way to as it stopped: to load it again would show the page before that. */
  let going: string | null = null;
  const gone = rendererGone(() => { if (!quits && !window.isDestroyed()) if (going === null) webContents.reload(); else void window.loadURL(going).catch(() => {}); });
  webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument, url }) => { if (isMainFrame && !isSameDocument) { gone.loading(); going = url; } });
  webContents.on("did-navigate", () => { going = null; });
  webContents.on("render-process-gone", (_event, details) => { if (!quits && gone.gone(details) !== null) log(`The page stopped (${details.reason}, ${details.exitCode}) and loads again.`); });
  return window;
}

/** A Mac leaves a black screen behind for a window that is hidden while it has the whole of one: it leaves that first. */
function hide(window: BrowserWindow): void {
  if (process.platform !== "darwin" || !window.isFullScreen()) { window.hide(); return; }
  window.once("leave-full-screen", () => window.hide());
  window.setFullScreen(false);
}
/** The window is closed. In the tray the app goes on, and says so the first time; without one there would be no way back to it. */
function stays(): void {
  if (!sign.isShown) { app.quit(); return; }
  const said = join(folder, "stays-in-tray");
  if (process.platform === "darwin" || statSync(said, { throwIfNoEntry: false })) return;
  try { appendFileSync(said, ""); } catch { return; }
  void alerts.show({ tag: "stays", title: words().staysHere, text: words().staysNote, open: "/", silent: true });
}

function trayItems(): MenuItemConstructorOptions[] {
  const says = words(), { ready } = updates;
  return [
    { label: says.inBrowser, enabled: ovis !== null, click: () => { if (ovis) void pages.outside(ovis.url); } },
    { label: says.atLogin, type: "checkbox", checked: opensAtLogin(env, HIDDEN), click: ({ checked }) => { openAtLogin(checked, env, HIDDEN); sign.renew(); } },
    { type: "separator" },
    ...ready === null ? [] : [{ label: says.update(ready), click: () => updates.install() }],
    ...ovis && !ovis.here ? [{ label: says.here, click: () => { start.here(); show(); } }] : [],
    ...carries ? [{ label: says.remove, click: () => { void remove(); } }, { type: "separator" as const }] : [],
    { label: says.quit, click: () => app.quit() },
  ];
}

function menu(): Menu {
  const says = words(), of = says.menu, isMac = process.platform === "darwin", line: MenuItemConstructorOptions = { type: "separator" }, item = (role: NonNullable<MenuItemConstructorOptions["role"]>, label: string): MenuItemConstructorOptions => ({ role, label });
  const browser: MenuItemConstructorOptions = { label: says.inBrowser, click: () => { if (ovis) void pages.outside(ovis.url); } }, checks: MenuItemConstructorOptions[] = updates.isOn ? [{ label: says.checks, click: () => { void check(); } }] : [];
  const removes: MenuItemConstructorOptions[] = carries ? [{ label: says.remove, click: () => { void remove(); } }, line] : [];
  const reload = (): void => { if (!main) return; if (pages.isOvis(main.webContents.getURL())) main.webContents.reload(); else void start.begin(); };
  return Menu.buildFromTemplate([
    ...isMac ? [{ label: "Ovis", submenu: [item("about", of.about), ...checks, line, ...removes, item("services", of.services), line, item("hide", of.hide), item("hideOthers", of.hideOthers), item("unhide", of.unhide), line, item("quit", says.quit)] }] : [],
    { label: says.file, submenu: [browser, line, ...isMac ? [item("close", of.close)] : [...checks, ...removes, { label: says.quit, accelerator: "Ctrl+Q", click: () => app.quit() }]] },
    { label: of.edit, submenu: [item("undo", of.undo), item("redo", of.redo), line, item("cut", says.cut), item("copy", says.copy), item("paste", says.paste), item("selectAll", says.selectAll)] },
    { label: says.view, submenu: [{ label: says.reload, accelerator: "CmdOrCtrl+R", click: reload }, item("toggleDevTools", of.devTools), line, item("resetZoom", of.size), item("zoomIn", of.larger), item("zoomOut", of.smaller), line, item("togglefullscreen", of.fullScreen)] },
    ...isMac ? [{ label: of.window, role: "windowMenu" as const, submenu: [item("minimize", of.minimize), item("zoom", of.zoom), line, item("front", of.front)] }] : [],
  ]);
}

async function ask(options: Electron.MessageBoxOptions): Promise<number> { return (main ? await dialog.showMessageBox(main, options) : await dialog.showMessageBox(options)).response; }
async function check(): Promise<void> {
  const looked = await updates.look();
  if (looked !== "held") await ask({ type: looked === "failed" ? "warning" : "info", message: looked === "failed" ? words().notChecked : words().newest });
}
/** Takes Ovis off this PC, for whoever is about to delete the app: on Windows and with a .deb its own removal does so. */
async function remove(): Promise<void> {
  const says = words();
  if (!carries || await ask({ type: "warning", message: says.removes, detail: says.removesNote, buttons: [says.yes, says.cancel], defaultId: 1, cancelId: 1 }) !== 0) return;
  try {
    sign.unload();
    if (!await takeOff(carries, folder, env)) { await ask({ type: "info", message: says.notOurs }); void start.begin(); return; }
    openAtLogin(false, env, HIDDEN);
    await ask({ type: "info", message: says.removed, detail: says.removedNote });
    app.quit();
  } catch (error) { log(`The removal failed: ${String(error)}`); await ask({ type: "error", message: says.notRemoved, detail: error instanceof Error ? error.message : String(error) }); void start.begin(); }
}

const from = ({ senderFrame }: IpcMainEvent | IpcMainInvokeEvent): boolean => pages.asks(senderFrame);
const ofStart = ({ sender, senderFrame }: IpcMainEvent): boolean => sender === main?.webContents && senderFrame?.parent === null && isStart(senderFrame.url);
const ofTray = (event: IpcMainEvent): boolean => from(event) && event.sender === sign.window?.webContents;
function hear(): void {
  // the page is only just about to be there, and its frame may not say its origin yet
  ipcMain.on("ovis:who", (event) => {
    const { sender, senderFrame } = event, url = senderFrame?.url ?? "";
    event.returnValue = senderFrame?.parent !== null ? null : sender === main?.webContents && isStart(url) ? { page: "start" } : !pages.isOvis(url) ? null
      : { page: sender === sign.window?.webContents ? "tray" : sender === main?.webContents ? "main" : "beside", version: app.getVersion() };
  });
  ipcMain.on("ovis:press", (event, press: unknown) => { if (ofStart(event) && isPress(press)) start.press(press); });
  ipcMain.handle("ovis:alert", (event, given: unknown) => { const alert = alertOf(given); return from(event) && alert ? alerts.show(alert) : false; });
  ipcMain.on("ovis:take-back", (event, tag: unknown) => { if (from(event) && typeof tag === "string") alerts.takeBack(tag); });
  ipcMain.handle("ovis:is-seen", (event) => from(event) && BrowserWindow.getFocusedWindow() !== null && powerMonitor.getSystemIdleTime() < AWAY_S);
  ipcMain.on("ovis:show", (event, open: unknown) => { if (from(event)) show(typeof open === "string" && open.startsWith("/") ? open : undefined); });
  ipcMain.handle("ovis:sign-in-returns", (event) => { if (!from(event)) throw new Error("Only Ovis signs in here"); return signIn.returns(); });
  ipcMain.handle("ovis:sign-in", async (event, page: unknown) => {
    if (!from(event) || typeof page !== "string") throw new Error("Only Ovis signs in here");
    try { return await signIn.open(page); } finally { if (event.sender === main?.webContents) show(); }
  });
  ipcMain.on("ovis:sign-in-end", (event) => { if (from(event)) signIn.end(); });
  ipcMain.on("ovis:tell", (event, waiting: unknown) => { if ((ofTray(event) || (from(event) && ovis?.here === false && event.sender === main?.webContents)) && typeof waiting === "number" && Number.isSafeInteger(waiting) && waiting >= 0) sign.tell(waiting); });
  ipcMain.on("ovis:fits", (event, height: unknown) => { if (ofTray(event) && typeof height === "number" && Number.isFinite(height)) sign.fits(Math.round(height)); });
  ipcMain.on("ovis:hide", (event) => { if (ofTray(event)) sign.hide(); });
  ipcMain.on("ovis:quit", (event) => { if (ofTray(event)) app.quit(); });
  ipcMain.on("ovis:install", (event) => { if (ofTray(event)) updates.install(); });
}

function begin(): void {
  // another start of the app shows the window, at the link it was handed
  app.on("second-instance", (_event, argv) => { if (!argv.includes(HIDDEN)) show(linkIn(argv) ?? undefined); });
  app.on("open-url", (event, link) => { event.preventDefault(); show(leadsTo(link) ?? undefined); });
  app.on("activate", () => show());
  app.on("window-all-closed", () => { /* `stays` says whether the app goes on */ });
  app.on("before-quit", () => { quits = true; });
  // an AppImage that unpacked itself, where the system mounts none, leaves its folder behind
  const unpacked = process.platform === "linux" ? extractedAppDir(process.env, process.execPath) : null;
  app.on("quit", () => { sign.end(); if (unpacked) try { if (!othersRunFrom(unpacked, process.pid)) rmSync(unpacked, { recursive: true, force: true }); } catch (error) { log(`${unpacked} was not removed: ${String(error)}`); } });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => app.quit());
  hear();
  void app.whenReady().then(async () => {
    app.setAppUserModelId("sh.ovis.desktop");
    app.userAgentFallback = `${app.userAgentFallback.replace(/ (?:Electron|Ovis|ovis-desktop)\/\S+/g, "")} ${APP_AGENT}/${app.getVersion()}`;
    // a Mac and Linux have the scheme from the app's own files; one that another program has on Windows stays with that
    if (app.isPackaged && process.platform === "win32" && !app.getApplicationNameForProtocol(`${LINK_SCHEME}://`)) app.setAsDefaultProtocolClient(LINK_SCHEME, process.execPath, ["--"]);
    pages.admit(session.defaultSession);
    wanted ??= linkIn(process.argv);
    // a Mac opens it at sign-in with no words of ours
    const isHidden = (process.argv.includes(HIDDEN) || (process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin)) && wanted === null, found = start.begin();
    // as somebody signs in, what draws the signs may come after the app
    const signs = await hasTray(isHidden ? 20_000 : 0);
    if (signs) await sign.begin();
    if (!isHidden || !signs) show();
    Menu.setApplicationMenu(menu());
    await found;
    await updates.begin();
    Menu.setApplicationMenu(menu());
  });
}

log(`Ovis app ${app.getVersion()} on ${process.platform} ${process.arch}, ${carries ? `with Ovis ${carries.version}` : "with no Ovis of its own"}; ${HOSTED} for another PC.`);
if (app.requestSingleInstanceLock()) begin(); else app.quit();
