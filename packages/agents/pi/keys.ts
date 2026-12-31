import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Agent, Running } from "../agent.ts";
import { text } from "../commands.ts";
import { type Surroundings, toldTo } from "../homes.ts";

/** Whether its terminal is one of Windows, which has Alt+Enter for itself. */
const isInWindows = async (told: Surroundings): Promise<boolean> => process.platform === "win32" || (process.platform === "linux" &&
  (["WSL_DISTRO_NAME", "WSL_INTEROP", "WSLENV"].some(told) || /microsoft|wsl/i.test(await readFile("/proc/version", "utf8").catch(() => ""))));

/** What the person has set in `keybindings.json`, also by the name it had before; undefined where nothing is. No key at all is a choice too. */
async function chosen(folder: string): Promise<string[] | undefined> {
  const file = await text(join(folder, "keybindings.json"), true);
  try {
    const keys = Object(JSON.parse(file?.replace(/^\uFEFF/, "") ?? "null")) as Record<string, unknown>, own = keys["app.message.followUp"] ?? keys["followUp"];
    return typeof own === "string" ? [own] : Array.isArray(own) ? own.filter((key) => typeof key === "string") : undefined;
  } catch { return undefined; }
}

/** `Agent.queueKey` of pi, and of what is built on it, by the folder that it keeps all in. */
export const queueKeysIn = (placeOf: (running: Running) => Promise<{ agent: string }>): Exclude<Agent["queueKey"], string | undefined> => async (running, isElsewhere) => {
  // of another PC only its folders tell anything
  if (isElsewhere) return [/^[A-Za-z]:[\\/]/.test(running.folder) ? "ctrl+q" : "alt+enter"];
  const own = await chosen((await placeOf(running)).agent);
  if (!own) return [await isInWindows(await toldTo(running.processes[0])) ? "ctrl+q" : "alt+enter"];
  // a letter by itself is a word that is begun
  return own.map((key) => key.trim().toLowerCase().replace(/(?<=^|\+)return$/, "enter").replace(/(?<=^|\+)escape$/, "esc")).filter((key) => /^(?:.+\+.|.*\w{2,})$/.test(key));
};
