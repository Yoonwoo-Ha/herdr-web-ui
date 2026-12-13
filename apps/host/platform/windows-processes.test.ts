import { expect, it } from "bun:test";

import { nativeProcessRows, type WindowsProcessApi, windowsProcessStarted } from "./windows-processes.ts";

interface FakeProcess { pid: number; parent: number; started: number; commandLine: string | null; listedParent?: number }

/** A Windows PC whose processes the test sets, counting the command lines it is asked for (#5555). */
function fakeWindows(processes: FakeProcess[]): { api: WindowsProcessApi; reads: number[] } {
  const reads: number[] = [];
  const api: WindowsProcessApi = {
    list: () => processes.map(({ pid, parent, listedParent }) => ({ pid, parent: listedParent ?? parent })),
    open: (pid) => {
      const found = processes.find((entry) => entry.pid === pid);
      if (!found) return null;
      return {
        started: () => found.started,
        parent: () => found.parent,
        path: () => `C:\\bin\\${found.pid}.exe`,
        commandLine: () => { reads.push(found.pid); return found.commandLine; },
        close: () => {},
      };
    },
  };
  return { api, reads };
}

const panes = (count: number): FakeProcess[] => Array.from({ length: count }, (_, index) => ({ pid: 100 + index, parent: 4, started: 1_000 + index, commandLine: `pwsh.exe -NoLogo ${index}` }));

it("reads each command line once while the processes stay the same", () => {
  const { api, reads } = fakeWindows(panes(35));
  const known = new Map();
  const first = nativeProcessRows(api, known);
  expect(reads).toHaveLength(35);
  expect(first?.find((row) => row.pid === 110)).toEqual({ pid: 110, parent: 4, path: "C:\\bin\\110.exe", commandLine: "pwsh.exe -NoLogo 10", started: 1_010 });
  reads.length = 0;
  for (let scan = 0; scan < 3; scan++) expect(nativeProcessRows(api, known)).toEqual(first);
  expect(reads).toEqual([]);
});

it("reads the command line of a process that started since the last scan", () => {
  const processes = panes(3);
  const { api, reads } = fakeWindows(processes);
  const known = new Map();
  nativeProcessRows(api, known);
  reads.length = 0;
  processes.push({ pid: 900, parent: 101, started: 5_000, commandLine: "omo.exe --resume" });
  const rows = nativeProcessRows(api, known);
  expect(reads).toEqual([900]);
  expect(rows?.find((row) => row.pid === 900)).toEqual({ pid: 900, parent: 101, path: "C:\\bin\\900.exe", commandLine: "omo.exe --resume", started: 5_000 });
});

it("takes the parent from the process it opened, when Windows handed the number on after the list was taken", () => {
  const processes = panes(3);
  const { api } = fakeWindows(processes);
  processes.push({ pid: 900, parent: 88, listedParent: 101, started: 9_000, commandLine: "gjc.exe" });
  expect(nativeProcessRows(api, new Map())?.find((row) => row.pid === 900)?.parent).toBe(88);
});

it("reads again a command line that could not be read, and only that one", () => {
  const processes = panes(3);
  const { api, reads } = fakeWindows(processes);
  const known = new Map();
  processes[2] = { ...processes[2]!, commandLine: null };
  nativeProcessRows(api, known);
  reads.length = 0;
  processes[2] = { ...processes[2]!, commandLine: "omo.exe" };
  const rows = nativeProcessRows(api, known);
  expect(reads).toEqual([102]);
  expect(rows?.find((row) => row.pid === 102)?.commandLine).toBe("omo.exe");
});

it("reads one process's creation time through one handle it always closes, listing nothing (#6529)", () => {
  const calls = { list: 0, opened: [] as number[], closed: 0, other: 0 };
  let failing = false;
  const api: WindowsProcessApi = {
    list: () => { calls.list++; return [{ pid: 101, parent: 4 }]; },
    open: (pid) => {
      calls.opened.push(pid);
      if (pid !== 101) return null;
      return {
        started: () => { if (failing) throw new Error("GetProcessTimes failed"); return 1_001; },
        parent: () => { calls.other++; return 4; },
        path: () => { calls.other++; return null; },
        commandLine: () => { calls.other++; return null; },
        close: () => { calls.closed++; },
      };
    },
  };
  expect(windowsProcessStarted(101, api)).toBe(1_001);
  expect(windowsProcessStarted(999, api), "a process it cannot open").toBeUndefined();
  failing = true;
  expect(() => windowsProcessStarted(101, api)).toThrow("GetProcessTimes failed");
  expect(calls).toEqual({ list: 0, opened: [101, 999, 101], closed: 2, other: 0 });
  expect(windowsProcessStarted(101, null), "no Windows API off Windows").toBeUndefined();
});

it("reads again a number Windows handed on to a new process", () => {
  const processes = panes(3);
  const { api, reads } = fakeWindows(processes);
  const known = new Map();
  nativeProcessRows(api, known);
  reads.length = 0;
  processes[1] = { pid: 101, parent: 4, started: 9_000, commandLine: "gjc.exe" };
  const rows = nativeProcessRows(api, known);
  expect(reads).toEqual([101]);
  expect(rows?.find((row) => row.pid === 101)).toEqual({ pid: 101, parent: 4, path: "C:\\bin\\101.exe", commandLine: "gjc.exe", started: 9_000 });
});
