import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { findHc, hcVersion } from "../../host/herdr-core/discovery.ts";
import { HC_RELEASE, installHc } from "../../host/herdr-core/install.ts";
import { HC_UPDATE_REQUIRED, supportedHcVersion } from "../../../packages/protocol/hc-version.ts";
import { ENV_FILES, readEnvFile } from "../plugin-settings.ts";
import { type Env, type Places } from "./places.ts";

/** The herdr-core on this PC is older than Ovis needs, and only its owner knows when its terminals may stop. */
export class CoreTooOld extends Error { constructor(readonly found: string) { super(`${HC_UPDATE_REQUIRED} Found herdr-core ${found}.`); } }

/** Its own installer's place for it on Windows, and one of those Ovis looks in (discovery.ts). */
const onWindows = (env: Env, home: string): string => join(env["LOCALAPPDATA"] || join(home, "AppData", "Local"), "Programs", "herdr-core");

/** The one an earlier install saved, as the server reads it: `.env` wins. */
function saved({ settings }: Places): string | undefined {
  let named: string | undefined;
  for (const name of ENV_FILES) if (existsSync(join(settings, name))) named = readEnvFile(join(settings, name))["OVIS_HC_BIN"] || named;
  return named;
}

/**
 * The herdr-core that Ovis runs its terminals on: the one this PC has, else the one in `carried`, put where herdr-core's
 * own installer puts it. One that is there is never replaced.
 */
export async function coreFor(places: Places, env: Env, carried: string): Promise<string> {
  const { home, platform } = places, named = env["OVIS_HC_BIN"] || saved(places), look = (bin?: string) => findHc({ env: { ...env, OVIS_HC_BIN: bin }, home, platform });
  // one that was named once and is gone, as with a former app that carried it, says nothing of the others
  const found = (named ? await look(named) : null) ?? await look();
  if (found) {
    if (!supportedHcVersion(found.version)) throw new CoreTooOld(found.version);
    return found.bin;
  }
  if (platform === "win32") return placeOnWindows(join(carried, "windows"), onWindows(env, home), env);
  const { path } = await installHc({ home, env: { ...env }, platform, fetch: Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const file = join(carried, basename(new URL(input instanceof Request ? input.url : input).pathname));
    return existsSync(file) ? new Response(new Uint8Array(readFileSync(file))) : fetch(input, init);
  }, { preconnect: () => {} }) });
  return path;
}

/** With the ConPTY beside it that it runs its terminals on, all of it or nothing. */
async function placeOnWindows(from: string, to: string, env: Env): Promise<string> {
  const program = join(to, "herdr-core.exe"), aside = `${to}.${process.pid}.new`;
  if (existsSync(program)) throw new Error(`${program} is there and does not answer as herdr-core. Ovis does not replace it`);
  mkdirSync(dirname(to), { recursive: true });
  try {
    cpSync(from, aside, { recursive: true });
    const version = await hcVersion(join(aside, "herdr-core.exe"), { ...env }, 20_000);
    if (version !== HC_RELEASE.version) throw new Error(`the herdr-core that comes with this app does not run here (it answered ${version ?? "nothing"})`);
    if (existsSync(to)) cpSync(aside, to, { recursive: true, force: false }); else renameSync(aside, to);
  } finally { rmSync(aside, { recursive: true, force: true }); }
  return program;
}
