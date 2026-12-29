import { MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import { type RelayServerInfo, withServer } from "../../../../../packages/mux/relay-channel.ts";
import { appShell } from "../appShell.ts";
import { requestFreshShell } from "../shellMode.ts";
import { type ReloadMemory, relaySkew, reloadOnce } from "./skew.ts";

declare const __APP_VERSION__: string;
const ours = (): string => typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "";
const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Whether this client and a PC that it has just reached go together (skew.ts). Throws where they do not: the PC speaks another
 * relay protocol, or takes no phone app as old as this one. "newer": the PC is newer than a page of app.ovis.sh.
 */
export function fits(server: RelayServerInfo): "newer" | "ok" {
  const skew = relaySkew({ server, shellVersion: ours(), bundled: appShell() !== null });
  if (skew === "protocol-mismatch" || skew === "app-outdated") throw withServer(new MuxProtocolError("unsupported_version", skew === "app-outdated" ? `The PC takes no app older than ${server.minSupportedClient}` : `The PC speaks relay protocol ${server.relayProtocol}`), server);
  return skew === "server-newer" && appShell() === null ? "newer" : "ok";
}

export function tabMemory(): ReloadMemory | null {
  try { return window.sessionStorage; } catch { return null; }
}

/** Brings the page of now from app.ovis.sh for a PC that is newer than this one, once in a tab; false where that was done already, or cannot be written down. `stays`, asked once more just before the page goes: it is not to go any more, and the next try to reach the PC finds it as it is. */
export function loadedAnew(serverId: string, version: string, stays: () => boolean, load = reloadPage): boolean {
  const memory = tabMemory();
  if (!memory || !reloadOnce(memory, ours(), version)) return false;
  void load(serverId, stays);
  return true;
}

export async function reloadPage(serverId: string | null, stays: () => boolean = () => false): Promise<void> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    // a worker check that hangs must not keep the stale shell up: the reload goes on without it
    await Promise.race([registration?.update(), wait(5000)]);
  } catch (error) { console.warn("Ovis: the service worker did not check for a newer shell", error); }
  if (serverId !== null) await freshShellNext(serverId);
  if (!stays()) window.location.reload();
}

/** The hosted shell's worker is asked to fetch its copy anew; the app's own copy has no worker to ask. */
export async function freshShellNext(serverId: string): Promise<void> {
  if (appShell() !== null) return;
  try { await requestFreshShell(caches, serverId); } catch (error) { console.warn("Ovis: the worker was not asked for a fresh shell", error); }
}
