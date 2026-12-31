import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linuxPower, macPower, NO_BATTERY, onBatteries, powerSource, UNKNOWN_POWER, windowsPower, windowsStatus } from "./power-source.ts";

const folder = mkdtempSync(join(tmpdir(), "power-source-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
let made = 0;
/** The supplies as Linux has them, a folder each. */
function supplies(all: Record<string, Record<string, string>>): string {
  const root = join(folder, String(made += 1));
  for (const [name, fields] of Object.entries(all)) {
    mkdirSync(join(root, name), { recursive: true });
    for (const [field, text] of Object.entries(fields)) writeFileSync(join(root, name, field), `${text}\n`);
  }
  return root;
}

it("knows what carries a PC, and says so only where its supplies agree", () => {
  expect([
    onBatteries([], []), onBatteries(["discharging"], [false]), onBatteries(["charging"], [true]), onBatteries(["full"], [true]), onBatteries(["full"], []),
    onBatteries(["discharging"], [true]), onBatteries(["charging"], [false]), onBatteries(["charging", "discharging"], []), onBatteries(["unknown"], [true]), onBatteries(["unknown"], [false]),
  ]).toEqual([null, true, false, false, null, null, null, null, false, null]);
});

it("reads the supplies of Linux: a battery that is empty soon, two as one by what each holds, and none of a mouse", async () => {
  const first = { type: "Battery", status: "Discharging", capacity: "18" }, second = { type: "Battery", status: "Discharging", capacity: "30" };
  expect(await linuxPower(supplies({ BAT0: first, AC: { type: "Mains", online: "0" } }))).toEqual({ battery: true, onBattery: true, percent: 18 });
  // (10 + 90) of (100 + 300), and not the middle of 18 and 30
  expect(await linuxPower(supplies({ BAT0: { ...first, energy_now: "10", energy_full: "100" }, BAT1: { ...second, energy_now: "90", energy_full: "300" } }))).toEqual({ battery: true, onBattery: true, percent: 25 });
  expect((await linuxPower(supplies({ BAT0: first, BAT1: second }))).percent).toBe(24);
  // watt hours and ampere hours are not to be added up
  expect((await linuxPower(supplies({ BAT0: { ...first, energy_now: "10", energy_full: "100" }, BAT1: { ...second, charge_now: "90", charge_full: "300" } }))).percent).toBe(24);
  expect((await linuxPower(supplies({ BAT0: { ...first, energy_now: "10", energy_full: "100", charge_now: "1", charge_full: "10" }, BAT1: { ...second, charge_now: "9", charge_full: "10" } }))).percent).toBe(50);
  expect(await linuxPower(supplies({ BAT0: { type: "Battery", status: "Charging", charge_now: "50", charge_full: "100" }, USB: { type: "USB_C", online: "1" } }))).toEqual({ battery: true, onBattery: false, percent: 50 });
  expect(await linuxPower(supplies({ mouse: { ...first, scope: "Device" }, BAT1: { ...first, present: "0" }, AC: { type: "Mains", online: "1" } }))).toEqual(NO_BATTERY);
  expect(await linuxPower(join(folder, "none"))).toEqual(NO_BATTERY);
});

it("reads what pmset of a Mac says", () => {
  expect(macPower("Now drawing from 'AC Power'\n")).toEqual({ battery: false, onBattery: false, percent: null });
  expect(macPower("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=4653155)\t17%; discharging; 1:02 remaining present: true\n")).toEqual({ battery: true, onBattery: true, percent: 17 });
  expect(macPower("Now drawing from 'AC Power'\n -InternalBattery-0 (id=4653155)\t100%; charged; 0:00 remaining present: true\n -APC Back-UPS (id=1)\t40%; charging\n")).toEqual({ battery: true, onBattery: false, percent: 100 });
  expect(macPower("")).toEqual(UNKNOWN_POWER);
});

it("reads the flags of Windows", () => {
  expect([windowsPower(0, 1, 19), windowsPower(1, 8, 60), windowsPower(0, 8, 60), windowsPower(0, 1, 255)]).toEqual([
    { battery: true, onBattery: true, percent: 19 }, { battery: true, onBattery: false, percent: 60 }, { battery: true, onBattery: null, percent: 60 }, { battery: true, onBattery: true, percent: null },
  ]);
  expect([windowsPower(1, 128, 100), windowsPower(1, 255, 255)]).toEqual([NO_BATTERY, UNKNOWN_POWER]);
});

it.if(process.platform === "win32")("is told by Windows itself whether it is plugged in", () => {
  // on battery, on power, or unknown
  expect([0, 1, 255]).toContain(windowsStatus()[0]!);
});

it("answers on this PC, whatever it is", async () => {
  const { battery, percent } = await powerSource();
  expect(battery || percent === null).toBe(true);
  expect(await powerSource("aix")).toEqual(UNKNOWN_POWER);
});
