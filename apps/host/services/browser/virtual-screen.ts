/**
 * A screen that nobody sees, for an agent's browser that has windows: Xvfb, one to each such browser. It has that also on a PC with a
 * desktop, so that no window of it ever stands before the person, or takes their keys.
 *
 * It ends by itself (`-terminate`) once the browser, its only client, has gone, and that goes as its pipe to this server ends: both are
 * gone too where this server was killed. Killed between the two, it leaves a screen without a browser, which the next start ends.
 * Only who has its cookie gets to it, and that is in the browser's profile, which is this user's alone.
 */
import { spawn } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONTROL_VIEWPORT } from "../../../../packages/protocol/browser-control.ts";

/**
 * So many dots it has to a pixel: as many as the sharpest picture that anybody asks for has. Chrome can draw a page sharper than its screen,
 * but then takes the mouse to be further down while words are marked, and scrolls there by itself.
 */
export const SCREEN_RATIO = 2;
/** In the profile, the cookie. */
const COOKIE = "ovis-screen";
/** So long it has to start (a busy PC: 70 ms), and so often another number is tried, as somebody else may have that one. */
const STARTS_MS = 5_000, TRIES = 5;
/** Its numbers are far above those that a desktop takes, which begin at 0. */
const NUMBERS = [2_000, 50_000] as const;

export interface VirtualScreen {
  /** what a browser is started with to be on it */
  readonly env: { readonly DISPLAY: string; readonly XAUTHORITY: string };
  close(): void;
}

/** An Xauthority file with one entry, good for any host and any number. */
function cookieFile(): Buffer {
  const part = (bytes: Buffer): Buffer => { const size = Buffer.alloc(2); size.writeUInt16BE(bytes.length); return Buffer.concat([size, bytes]); };
  return Buffer.concat([Buffer.from([0xff, 0xff]), part(Buffer.alloc(0)), part(Buffer.alloc(0)), part(Buffer.from("MIT-MAGIC-COOKIE-1")), part(randomBytes(16))]);
}

/** Ends a screen that was left with that cookie. */
function clears(cookie: string): void {
  for (const pid of readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      if (args[args.indexOf("-auth") + 1] === cookie && args.includes("-displayfd")) process.kill(Number(pid), "SIGTERM");
    } catch { /* it has gone, or is another user's */ }
  }
}

async function starts(program: string, cookie: string): Promise<VirtualScreen | null> {
  const display = `:${randomInt(...NUMBERS)}`, size = `${CONTROL_VIEWPORT.width * SCREEN_RATIO}x${CONTROL_VIEWPORT.height * SCREEN_RATIO}x24`;
  const child = spawn(program, [display, "-displayfd", "3", "-screen", "0", size, "-nolisten", "tcp", "-auth", cookie, "-terminate"], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
  const { promise, resolve } = Promise.withResolvers<boolean>(), late = setTimeout(() => resolve(false), STARTS_MS);
  child.once("error", () => resolve(false));
  child.once("exit", () => resolve(false));
  // it writes its number there once it can be reached
  child.stdio[3]?.once("data", () => resolve(true));
  const is = await promise;
  clearTimeout(late);
  if (is) return { env: { DISPLAY: display, XAUTHORITY: cookie }, close: () => { child.kill("SIGTERM"); } };
  child.kill("SIGKILL");
  return null;
}

/** A screen for the browser that is about to start on that profile, or null where this PC has no Xvfb, or none that starts. `find`: where it is. */
export async function virtualScreen(profile: string, find: () => string | null = () => Bun.which("Xvfb")): Promise<VirtualScreen | null> {
  const program = process.platform === "linux" ? find() : null;
  if (program === null) return null;
  const cookie = join(profile, COOKIE);
  clears(cookie);
  writeFileSync(cookie, cookieFile(), { mode: 0o600 });
  for (let n = 0; n < TRIES; n++) {
    const screen = await starts(program, cookie);
    if (screen) return screen;
  }
  console.warn("Xvfb did not start: the agent's browser has no windows, and some sites refuse one without.");
  return null;
}
