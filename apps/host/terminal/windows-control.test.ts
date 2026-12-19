import { expect, it } from "bun:test";
import { controlCommands, knownWindowsControl, sendCommands } from "./windows-control.ts";

const daemon = (version: string, protocol = 22) => ({ version, protocol });

it("takes the control CLI of herdr 0.9.3 and later, a preview of a later release too", () => {
  for (const version of ["0.9.3", "0.9.5", "0.9.5-preview.47171967debc", "0.9.6", "0.10.0", "1.0.0"]) {
    expect(knownWindowsControl("win32", daemon(version), `herdr ${version}\n`)).toBe(true);
  }
  for (const version of ["0.9.2", "0.9.0", "0.8.9", "0.9", "0.9.5preview", "", "herdr"]) {
    expect(knownWindowsControl("win32", daemon(version), `herdr ${version}`)).toBe(false);
  }
});

it("refuses a control CLI that is not the daemon's own, another protocol, a runtime, or another platform", () => {
  expect(knownWindowsControl("win32", daemon("0.9.6"), "herdr 0.9.5")).toBe(false);
  expect(knownWindowsControl("win32", daemon("0.9.6", 23), "herdr 0.9.6")).toBe(false);
  expect(knownWindowsControl("win32", { ...daemon("0.9.6"), runtime: "wsl" }, "herdr 0.9.6")).toBe(false);
  expect(knownWindowsControl("linux", daemon("0.9.6"), "herdr 0.9.6")).toBe(false);
});

const scroll = (direction: string, column: number, row: number) => ({ type: "terminal.scroll", direction, lines: 3, source: "wheel", column, row });

it("hands herdr the browser's wheel reports as its own wheel events, at their 0-based cell", () => {
  expect(controlCommands("\x1b[<64;40;12M")).toEqual([scroll("up", 39, 11)]);
  expect(controlCommands("\x1b[<65;41;13M\x1b[<65;41;13M")).toEqual([scroll("down", 40, 12), scroll("down", 40, 12)]);
  expect(controlCommands("\x1b[<64;1;1M")).toEqual([scroll("up", 0, 0)]);
});

it("keeps a cell inside the u16 range herdr's command takes", () => {
  expect(controlCommands("\x1b[<64;99999;0M")).toEqual([scroll("up", 0xffff, 0)]);
});

it("types everything that is not only wheel reports: typing, a click, a wheel with a modifier, a release, a report with text around it", () => {
  for (const text of ["a", "\r", "\x1b[<0;5;5M", "\x1b[<80;5;5M", "\x1b[<64;5;5m", "\x1b[<64;5;5Ma", "x\x1b[<64;5;5M", "\x1b[13;28;10;1;8;1_\x1b[13;28;10;0;8;1_"]) {
    expect(controlCommands(text)).toEqual([{ type: "terminal.input", text }]);
  }
});

// herdr took the first wheel command and refused the next: what it took reached the pane, by this writer
it("records the commands herdr took, a prefix of a write it cut short too, and none of a write it refused at once", () => {
  const told = (taken: number, open = true) => {
    let recorded = 0;
    let sent = 0;
    const admission = { now: () => { recorded++; }, begin: () => () => {}, leave() {}, unsure() {} };
    const ok = sendCommands([{ n: 1 }, { n: 2 }, { n: 3 }], () => sent++ < taken, { enter: () => open ? admission : null, admit: async () => admission });
    return { ok, recorded, sent };
  };
  expect(told(3)).toEqual({ ok: true, recorded: 1, sent: 3 });
  expect(told(1)).toEqual({ ok: false, recorded: 1, sent: 2 });
  expect(told(0)).toEqual({ ok: false, recorded: 0, sent: 1 });
  // another connection's typing lease shuts the gate: nothing is sent, nothing recorded
  expect(told(3, false)).toEqual({ ok: false, recorded: 0, sent: 0 });
});
