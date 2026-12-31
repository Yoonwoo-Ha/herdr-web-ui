/**
 * `ovis-server setup <install|remove>`: what the desktop app has done on this PC, by the server it carries, as the app's own
 * process has no Bun. No command somebody types. `install` reads one JSON object from its input (`Asked`) and answers a line
 * of JSON for each step it begins, and one for how it ended.
 */
import { formerApp } from "./setup/former.ts";
import { CoreTooOld } from "./setup/core.ts";
import { setUp, type SetUpDone } from "./setup/install.ts";
import { placesOf } from "./setup/places.ts";
import { takeOff } from "./setup/remove.ts";
import type { Step } from "./setup/steps.ts";
import { loginPathProbe, loginShell } from "../host/platform/login-shell.ts";

export interface Asked {
  readonly carried: string;
  readonly version: string;
  /** the folder of the former app, whose state this PC's Ovis is to have */
  readonly takes?: string;
  readonly publicKey?: string;
  readonly counts?: boolean;
}
/** `core_old`: this PC has a herdr-core that Ovis cannot use, `found`, and only its owner can update it. */
export type SetupSays = { readonly begins: Step } | { readonly done: SetUpDone } | { readonly removed: boolean } | { readonly failed: string; readonly code?: "core_old"; readonly found?: string };

const say = (line: SetupSays): void => { process.stdout.write(`${JSON.stringify(line)}\n`); };

/** An app that was opened from the Dock has only the system's PATH, and the agents in the terminals need that of somebody's own shell. */
async function terminalPath(): Promise<string | undefined> {
  const { PATH } = process.env, shell = process.platform === "win32" ? null : loginShell();
  if (shell === null) return PATH;
  return (await loginPathProbe({ shell, timeoutMs: 5_000 })(new AbortController().signal)).path ?? PATH;
}

export async function runSetup(words: readonly string[] = process.argv.slice(2)): Promise<void> {
  const [what] = words, places = placesOf();
  try {
    if (what === "install") {
      const { takes, ...asked } = JSON.parse(await Bun.stdin.text()) as Asked, env = { ...process.env, PATH: await terminalPath() };
      say({ done: await setUp({ ...asked, places, env, takes: takes === undefined ? undefined : formerApp(takes) ?? undefined, begins: (step) => say({ begins: step }) }) });
    } else if (what === "remove") say({ removed: takeOff(places) });
    else throw new Error("usage: ovis-server setup <install|remove>");
  } catch (error) {
    say({ failed: error instanceof Error ? error.message : String(error), ...error instanceof CoreTooOld && { code: "core_old" as const, found: error.found } });
    process.exitCode = 1;
  }
}

if (import.meta.main) await runSetup();
