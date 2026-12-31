/** How the app comes to a page of Ovis: it opens the one of this PC, brings one over or sets one up, and asks only what nobody but its owner can know. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hasIn, markTaken } from "../../cli/setup/former.ts";
import { type Installed, type Places, stateOf } from "../../cli/setup/places.ts";
import { answers, type Carries, find, setUp, SetupFailed, urlOf, usualIn } from "./ovis.ts";
import { HOSTED } from "./pages.ts";
import type { Press, View } from "./view.ts";

/** What the app keeps of its own: where Ovis answered the last time, and that somebody has theirs on another PC. */
interface Kept { readonly url?: string; readonly elsewhere?: boolean }

export interface Hears {
  view(view: View): void;
  /** A page of Ovis is there, `at` a screen of it: that of this PC (`here`), or of an account. */
  ovis(url: string, here: boolean, at?: string): void;
  log(line: string): void;
  showLog(): void;
}

export class Start {
  #busy: Promise<void> | null = null;
  /** What "try again" does. */
  #again: () => Promise<void> = () => this.#begin();
  /** Where Ovis answers once somebody has read that it is ready, and whether nothing can be open in it yet. */
  #ready: { url: string; empty: boolean } | null = null;
  constructor(private readonly places: Places, private readonly folder: string, private readonly carries: Carries | null, private readonly env: Record<string, string>, private readonly hears: Hears) {}

  /** Once more from its beginning, as after Ovis went away. */
  begin(): Promise<void> { return this.#does(() => this.#begin()); }

  press(press: Press): void {
    switch (press.press) {
      case "log": this.hears.showLog(); return;
      case "again": void this.#does(this.#again); return;
      case "elsewhere": this.#keep({ elsewhere: true }); this.hears.ovis(HOSTED, false); return;
      case "here": void this.#does(() => this.#sets("setsUp", { counts: press.counts })); return;
      case "begin": if (this.#ready) this.hears.ovis(this.#ready.url, true, press.phone ? "/settings/devices" : this.#ready.empty ? "/new" : undefined); return;
      case "keep": void this.#does(async () => {
        const found = find(this.places, this.folder, this.carries);
        if (found.is !== "both") return this.#begin();
        if (press.which === "app") return this.#sets("moves", { former: true });
        markTaken(this.folder, "installed");
        return this.#begin();
      });
    }
  }
  /** Somebody has theirs on this PC after all. */
  here(): void { this.#keep({}); void this.begin(); }

  #does(what: () => Promise<void>): Promise<void> {
    return this.#busy ??= what().catch((error: unknown) => {
      const why = error instanceof Error ? error.message : String(error), isSetup = error instanceof SetupFailed;
      this.hears.log(`${isSetup ? "The setup" : "The start"} failed: ${why}`);
      this.hears.view({ is: "failed", of: isSetup ? "notSetUp" : "notStarted", why, ...isSetup && error.coreOld !== undefined && { coreOld: error.coreOld } });
    }).finally(() => { this.#busy = null; });
  }

  async #begin(): Promise<void> {
    this.#again = () => this.#begin();
    const found = find(this.places, this.folder, this.carries);
    switch (found.is) {
      case "here": return this.#opens(found.installed);
      case "older": return this.#sets("updates");
      case "former": return this.#sets("moves", { former: true });
      case "both": this.hears.view({ is: "which", app: found.former, installed: { ...hasIn(stateOf(this.places)), version: found.installed.version } }); return;
      case "none": {
        const { elsewhere, url } = this.#kept();
        if (elsewhere) { this.hears.ovis(HOSTED, false); return; }
        // one that came in no way that is known here, as from a checkout
        this.hears.view({ is: "opening" });
        for (const at of new Set([...url ? [url] : [], usualIn(this.places)])) if (await answers(at)) { this.hears.ovis(at, true); return; }
        this.hears.view({ is: "where", here: this.carries !== null });
      }
    }
  }

  async #opens(installed: Installed): Promise<void> {
    this.hears.view({ is: "opening" });
    const url = await urlOf(installed, this.places, this.env, this.#kept().url);
    this.#keep({ url });
    this.hears.ovis(url, true);
  }

  /** Has the Ovis that the app carries set up here, in the place of an older one, or as that of a former app goes on. */
  async #sets(at: "setsUp" | "updates" | "moves", { former = false, counts }: { former?: boolean; counts?: boolean } = {}): Promise<void> {
    if (!this.carries) throw new SetupFailed("This app carries no Ovis");
    this.#again = () => this.#sets(at, { former, ...counts !== undefined && { counts } });
    this.hears.view({ is: "works", at, step: null });
    const found = former ? find(this.places, this.folder, this.carries) : null, takes = found && "former" in found ? found.former : undefined;
    try {
      const { url, version, signIn } = await setUp(this.carries, this.folder, this.env, { ...takes && { takes }, ...counts !== undefined && { counts }, begins: (step) => this.hears.view({ is: "works", at, step }) });
      this.hears.log(`Ovis ${version} answers at ${url}${signIn === null ? "" : `, and does not start at sign-in: ${signIn}`}.`);
      this.#keep({ url });
      this.#ready = { url, empty: at === "setsUp" };
      if (at === "updates") this.hears.ovis(url, true);
      else this.hears.view(takes ? { is: "moved", devices: takes.devices > 0, account: takes.account } : { is: "ready", signIn });
    } catch (error) {
      // an older one that runs on is worth more than what came of its update
      if (at !== "updates" || !(error instanceof SetupFailed)) throw error;
      this.hears.log(`Ovis was not updated: ${error.message}`);
      const now = find(this.places, this.folder, this.carries);
      if (!("installed" in now)) throw error;
      return this.#opens(now.installed);
    }
  }

  get #file(): string { return join(this.folder, "app.json"); }
  #kept(): Kept { try { return JSON.parse(readFileSync(this.#file, "utf8")) as Kept; } catch { return {}; } }
  #keep(kept: Kept): void { if (!existsSync(this.folder)) mkdirSync(this.folder, { recursive: true }); writeFileSync(this.#file, `${JSON.stringify(kept)}\n`); }
}
