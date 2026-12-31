/** The sign in the tray with how many agents wait, and the small window under it. That one is there from the start, as its page also brings the alerts. */
import { execFile } from "node:child_process";
import { app, BrowserWindow, Menu, type MenuItemConstructorOptions, nativeTheme, type Rectangle, screen, Tray, type WebPreferences } from "electron";
import { rendererGone } from "./renderer-gone.ts";
import { toneNow, trayIcon, type Tone } from "./icons.ts";
import type { Words } from "./words.ts";

export const WIDTH = 360;
const LEAST = 120, MOST = 720, GAP = 6;
/** The page did not come: it is asked for again after so long, as Ovis may be starting anew. */
const AGAIN_MS = [1_000, 3_000, 10_000];
/** An Ovis from before the small window has another page there, which never says that it is drawn. */
const DRAWN_MS = 20_000;

/** Where the small window stands: under the sign or over it, whichever side of `area` that is at, and all of it on the screen. */
export function placeOf(sign: Rectangle, area: Rectangle, height: number): Rectangle {
  const tall = Math.min(Math.max(height, LEAST), MOST, area.height - 2 * GAP), x = Math.round(sign.x + sign.width / 2 - WIDTH / 2), above = sign.y + sign.height / 2 > area.y + area.height / 2;
  const y = above ? Math.min(sign.y, area.y + area.height) - tall - GAP : Math.max(sign.y + sign.height, area.y) + GAP;
  return { x: Math.min(Math.max(x, area.x + GAP), area.x + area.width - WIDTH - GAP), y: Math.min(Math.max(y, area.y + GAP), area.y + area.height - tall - GAP), width: WIDTH, height: tall };
}

const BUS = "org.freedesktop.DBus", WATCHER = "org.kde.StatusNotifierWatcher";
/** By whichever of the two a Linux desktop has. */
const ASKS = [["dbus-send", "--session", "--print-reply", `--dest=${BUS}`, "/org/freedesktop/DBus", `${BUS}.NameHasOwner`, `string:${WATCHER}`], ["gdbus", "call", "--session", "--dest", BUS, "--object-path", "/org/freedesktop/DBus", "--method", `${BUS}.NameHasOwner`, WATCHER]] as const;
/** Whether something on this PC draws the signs of a tray: a Mac and Windows do, and a Linux desktop where it says so, within `waitMs`. */
export async function hasTray(waitMs = 0): Promise<boolean> {
  if (process.platform !== "linux") return true;
  for (const end = Date.now() + waitMs; ;) {
    for (const [program, ...words] of ASKS) if (await new Promise<boolean>((done) => { execFile(program, words, { timeout: 3_000 }, (error, out) => done(!error && /\btrue\b/.test(out))); })) return true;
    if (Date.now() >= end) return false;
    await new Promise((next) => setTimeout(next, 500));
  }
}

export interface Does {
  readonly folder: string;
  readonly words: () => Words;
  readonly look: WebPreferences;
  /** The large window. */
  readonly open: () => void;
  readonly items: () => MenuItemConstructorOptions[];
  /** The page of the small window is made. */
  readonly made: (window: BrowserWindow) => void;
  /** The app is on its way out: a window that does not close then would hold it here. */
  readonly quits: () => boolean;
  readonly log: (line: string) => void;
}

export class Sign {
  #tray: Tray | null = null;
  #window: BrowserWindow | null = null;
  #tone: Tone = "dark";
  #waiting = 0;
  #height = 240;
  /** The page says that it is drawn, as only one that has this window does. */
  #isDrawn = false;
  #hidden = 0;
  #at: string | null = null;
  constructor(private readonly does: Does) {}

  get isShown(): boolean { return this.#tray !== null; }
  /** Its own window, or none. */
  get window(): BrowserWindow | null { return this.#window; }

  /** Puts the sign there. */
  async begin(): Promise<void> {
    this.#tone = await toneNow();
    this.#tray = new Tray(trayIcon(this.does.folder, this.#tone, false));
    // Linux has only the menu for a press
    if (process.platform !== "linux") {
      this.#tray.on("click", () => this.#press());
      this.#tray.on("right-click", () => this.#tray?.popUpContextMenu(Menu.buildFromTemplate(this.#items())));
    } else this.#tray.on("click", this.does.open);
    nativeTheme.on("updated", () => { void toneNow().then((tone) => { if (tone !== this.#tone) { this.#tone = tone; this.#draw(); } }); });
    this.#draw();
  }

  /** The page of the small window, at Ovis's address. */
  load(url: string): void {
    if (this.#at === url && this.#window) return;
    this.#at = url;
    this.#window?.destroy();
    this.#isDrawn = false;
    const window = this.#window = new BrowserWindow({
      width: WIDTH, height: this.#height, show: false, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, title: "Ovis",
      // its page is to know from the start that nobody sees it
      paintWhenInitiallyHidden: false, ...process.platform === "darwin" && { type: "panel" }, backgroundColor: nativeTheme.shouldUseDarkColors ? "#22262e" : "#ffffff", webPreferences: this.does.look,
    });
    if (process.platform === "darwin") window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    window.on("blur", () => { if (!window.webContents.isDevToolsOpened()) this.hide(); });
    window.on("close", (event) => { if (!this.does.quits()) { event.preventDefault(); this.hide(); } });
    this.does.made(window);
    let tries = 0, drawn: ReturnType<typeof setTimeout> | undefined;
    const go = (): void => { if (this.#window === window && !window.isDestroyed()) window.loadURL(new URL("/tray", url).href).catch(() => { /* did-fail-load */ }); };
    window.webContents.on("did-fail-load", (_event, code, _what, _url, isMain) => { if (isMain && code !== -3) setTimeout(go, AGAIN_MS[Math.min(tries++, AGAIN_MS.length - 1)]); });
    window.webContents.on("did-finish-load", () => { tries = 0; clearTimeout(drawn); drawn = setTimeout(() => { if (!this.#isDrawn && this.#window === window) { this.does.log("This Ovis has no small window for the tray."); this.unload(); } }, DRAWN_MS); });
    const gone = rendererGone(go);
    window.webContents.on("render-process-gone", (_event, details) => { if (!this.does.quits() && gone.gone(details) !== null) this.does.log(`The page of the tray stopped (${details.reason}).`); });
    window.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => { if (isMainFrame && !isSameDocument) gone.loading(); });
    go();
  }
  unload(): void { const window = this.#window; this.#window = null; this.#at = null; window?.destroy(); this.tell(0); }

  /** So many wait, as its page says. */
  tell(waiting: number): void {
    this.#isDrawn = this.#window !== null;
    this.#waiting = waiting;
    if (process.platform !== "win32") app.setBadgeCount(waiting);
    this.#draw();
  }
  fits(height: number): void {
    this.#height = height;
    if (this.#window?.isVisible()) this.#place(this.#window);
  }

  /** The window under the sign, or the large one where Ovis has none for it. */
  show(): void {
    const window = this.#window;
    if (!window || !this.#isDrawn) return this.does.open();
    this.#place(window);
    window.show();
  }
  hide(): void { if (this.#window?.isVisible()) { this.#hidden = Date.now(); this.#window.hide(); } }
  /** Something of its menu is another by now. */
  renew(): void { this.#draw(); }
  end(): void { this.#window?.destroy(); this.#tray?.destroy(); this.#tray = null; }

  /** The press that closes it takes the focus from it first, by which it has closed already. */
  #press(): void { if (this.#window?.isVisible() || Date.now() - this.#hidden < 250) this.hide(); else this.show(); }
  #place(window: BrowserWindow): void {
    // Linux does not say where its sign is: the window stands at the upper right then, where most have it
    const sign = this.#tray?.getBounds(), known = sign && sign.width > 0 ? sign : null, { workArea: area } = known ? screen.getDisplayMatching(known) : screen.getPrimaryDisplay();
    window.setBounds(placeOf(known ?? { x: area.x + area.width, y: area.y, width: 0, height: 0 }, area, this.#height));
  }
  #items(): MenuItemConstructorOptions[] {
    const words = this.does.words();
    return [...this.#waiting > 0 ? [{ label: words.waiting(this.#waiting), enabled: false }, ...process.platform === "linux" && this.#isDrawn ? [{ label: words.see, click: () => this.show() }] : [], { type: "separator" as const }] : [], { label: words.open, click: this.does.open }, ...this.does.items()];
  }
  #draw(): void {
    const tray = this.#tray;
    if (!tray) return;
    tray.setImage(trayIcon(this.does.folder, this.#tone, this.#waiting > 0));
    tray.setToolTip(this.#waiting > 0 ? `Ovis: ${this.does.words().waiting(this.#waiting)}` : "Ovis");
    if (process.platform === "darwin") tray.setTitle(this.#waiting > 0 ? ` ${this.#waiting}` : "", { fontType: "monospacedDigit" });
    if (process.platform === "linux") tray.setContextMenu(Menu.buildFromTemplate(this.#items()));
  }
}
