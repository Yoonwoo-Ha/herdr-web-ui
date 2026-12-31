/**
 * What this PC runs on, and how full its batteries are. How the supplies of Linux are read as one and what the flags of
 * Windows mean is adapted from GOAT 2 (`goat-si/goat`, MIT), crates/goat2-host-kit/src/power.rs.
 */
import { dlopen, FFIType } from "bun:ffi";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface PowerSource {
  /** It has a battery of its own. That of a mouse is none, and neither is a UPS. */
  battery: boolean;
  /** false for a PC without one; null where nobody can tell. */
  onBattery: boolean | null;
  /** How full it is, from 0 to 100; null where nobody can tell. */
  percent: number | null;
}
export const UNKNOWN_POWER: PowerSource = { battery: false, onBattery: null, percent: null }, NO_BATTERY: PowerSource = { battery: false, onBattery: false, percent: null };

type Charge = "charging" | "discharging" | "full" | "unknown";
const CHARGES: Readonly<Record<string, Charge>> = { Charging: "charging", Discharging: "discharging", Full: "full", "Not charging": "full" };
const ADAPTERS = new Set(["Mains", "USB", "USB_C", "USB_PD", "USB_PD_DRP", "Wireless"]);
const PMSET_MS = 2_000;

/** Whether the batteries carry the PC; null where its supplies contradict each other, as in the moment a cable is put in. */
export function onBatteries(batteries: readonly Charge[], adapters: readonly boolean[]): boolean | null {
  if (batteries.length === 0) return null;
  const charging = batteries.includes("charging"), discharging = batteries.includes("discharging"), online = adapters.includes(true);
  if (discharging && (charging || online)) return null;
  if (charging && adapters.length > 0 && !online) return null;
  return online || charging ? false : discharging ? true : null;
}

/** What a cell holds, and how much it can. */
interface Held { now: number; full: number }
/** Some tell that in watt hours (`energy`), some in ampere hours (`amount`). */
interface Cell { charge: Charge; capacity: number | null; energy: Held | null; amount: Held | null }
const whole = (text: string | undefined): number | null => text !== undefined && /^\d+$/.test(text) ? Number(text) : null;
const heldOf = (now: number | null, full: number | null): Held | null => now !== null && full ? { now, full } : null;

/** All cells as one battery: by what each holds where all of them tell that in the same unit, for a small one is empty long before a large one is. */
function percentOf(cells: readonly Cell[]): number | null {
  for (const unit of ["energy", "amount"] as const) {
    const all = cells.flatMap((cell) => cell[unit] ?? []), sum = (of: keyof Held): number => all.reduce((sum, held) => sum + held[of], 0);
    if (all.length > 0 && all.length === cells.length) return Math.min(100, Math.floor(sum("now") * 100 / sum("full")));
  }
  const known = cells.flatMap(({ capacity }) => capacity === null ? [] : [Math.min(100, capacity)]);
  return known.length > 0 ? Math.floor(known.reduce((sum, one) => sum + one, 0) / known.length) : null;
}

/** As the kernel of Linux tells it, a folder for each supply. */
export async function linuxPower(root = "/sys/class/power_supply"): Promise<PowerSource> {
  const cells: Cell[] = [], adapters: boolean[] = [];
  await Promise.all((await readdir(root).catch(() => [])).map(async (name) => {
    const field = (of: string): Promise<string | undefined> => readFile(join(root, name, of), "utf8").then((text) => text.trim(), () => undefined);
    const [type, scope, present] = await Promise.all([field("type"), field("scope"), field("present")]);
    // what a mouse or a headset says of itself
    if (scope !== undefined && scope !== "System") return;
    if (type === "Battery" && present !== "0") {
      const [status, capacity, energy, energyFull, charge, chargeFull] = await Promise.all(["status", "capacity", "energy_now", "energy_full", "charge_now", "charge_full"].map(field));
      cells.push({ charge: CHARGES[status ?? ""] ?? "unknown", capacity: whole(capacity), energy: heldOf(whole(energy), whole(energyFull)), amount: heldOf(whole(charge), whole(chargeFull)) });
    } else if (type !== undefined && ADAPTERS.has(type)) {
      const online = whole(await field("online"));
      if (online !== null) adapters.push(online > 0);
    }
  }));
  return cells.length === 0 ? NO_BATTERY : { battery: true, onBattery: onBatteries(cells.map((cell) => cell.charge), adapters), percent: percentOf(cells) };
}

/** As `pmset -g batt` of a Mac tells it. */
export function macPower(said: string): PowerSource {
  const from = /^Now drawing from '([^']+)'/m.exec(said)?.[1], cells = [...said.matchAll(/^\s*-InternalBattery\S*[^\t\n]*\t(\d+)%/gm)].map(([, percent]) => Number(percent));
  return { battery: cells.length > 0, onBattery: from === "Battery Power" ? true : from === "AC Power" ? false : null, percent: cells.length > 0 ? Math.floor(cells.reduce((sum, one) => sum + one, 0) / cells.length) : null };
}

/** Of `SYSTEM_POWER_STATUS`: `line` 0 is on battery and 1 on power; of `flags`, 8 is charging, 128 no battery and 255 nothing known. */
export function windowsPower(line: number, flags: number, percent: number): PowerSource {
  if (flags === 255 || (flags & 128) !== 0) return flags === 255 ? UNKNOWN_POWER : NO_BATTERY;
  return { battery: true, onBattery: line === 0 && (flags & 8) === 0 ? true : line === 1 ? false : null, percent: percent > 100 ? null : percent };
}

const openKernel = () => dlopen("kernel32.dll", { GetSystemPowerStatus: { args: [FFIType.ptr], returns: FFIType.i32 } });
let kernel: ReturnType<typeof openKernel> | undefined;
/** `SYSTEM_POWER_STATUS` as Windows fills it in. */
export function windowsStatus(): Buffer {
  const status = Buffer.alloc(12);
  if ((kernel ??= openKernel()).symbols.GetSystemPowerStatus(status) === 0) throw new Error("Windows does not tell its power status");
  return status;
}

/** What it runs on now. What cannot be read is unknown, and no error. */
export async function powerSource(platform: NodeJS.Platform = process.platform): Promise<PowerSource> {
  try {
    if (platform === "linux") return await linuxPower();
    if (platform === "darwin") return macPower(await new Response(Bun.spawn(["/usr/bin/pmset", "-g", "batt"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: PMSET_MS }).stdout).text());
    if (platform !== "win32") return UNKNOWN_POWER;
    const status = windowsStatus();
    return windowsPower(status[0]!, status[1]!, status[2]!);
  } catch { return UNKNOWN_POWER; }
}
