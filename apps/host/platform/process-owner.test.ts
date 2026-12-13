import { expect, it } from "bun:test";

import { parseBirth, recordedBirthMatch, type BirthReading, type ProcessBirth } from "./process-owner.ts";

// CIM's creation time can be an hour off the handle's for a process started in the hour repeated as daylight saving time
// ends, so a Windows birth is compared only with one of the same source: a live owner must keep its lock (#6534). The
// readings are handed in, so the case runs on every platform.
it("compares a Windows birth only with one of the same source, and keeps an owner whose handle birth only CIM can read now", () => {
  const H = 1_790_886_000_123, hour = 3_600_000;
  const handle = (ms: number): ProcessBirth => ({ platform: "win32", value: String(ms), source: "handle" });
  const cim = (ms: number): ProcessBirth => ({ platform: "win32", value: String(ms), source: "cim" });
  const read = (birth: ProcessBirth): BirthReading => ({ state: "identified", birth });
  const noCim = () => { throw new Error("births of one source need no CIM read"); };

  // recorded through the handle, and the process cannot be opened now: CIM's reading, an hour off, proves nothing
  expect(recordedBirthMatch(1, handle(H), read(cim(H + hour)), () => String(H + hour)), "regression (fails on b649ed54): the live owner read as another process").toBe("unknown");
  expect(recordedBirthMatch(1, handle(H), read(cim(H)), noCim)).toBe("unknown");
  expect(recordedBirthMatch(1, handle(H), read(cim(H + 2 * hour)), noCim)).toBe("other");
  expect(recordedBirthMatch(1, handle(H), read(handle(H)), noCim)).toBe("same");
  expect(recordedBirthMatch(1, handle(H), read(handle(H + hour)), noCim)).toBe("other");
  expect(recordedBirthMatch(1, cim(H + hour), read(cim(H + hour)), noCim)).toBe("same");
  // a birth an older version recorded through CIM (no source), read now through the handle: CIM's reading now decides,
  // and one that cannot be read proves nothing
  const older: ProcessBirth = { platform: "win32", value: String(H + hour) };
  expect(recordedBirthMatch(1, older, read(handle(H + hour)), noCim)).toBe("same");
  expect(recordedBirthMatch(1, older, read(handle(H)), () => String(H + hour))).toBe("same");
  expect(recordedBirthMatch(1, older, read(handle(H)), () => null)).toBe("unknown");
  expect(recordedBirthMatch(1, older, read(handle(H)), () => String(H))).toBe("other");
  // the source survives a record's round trip, so a handle birth is never read back as CIM's
  expect(parseBirth(JSON.parse(JSON.stringify(handle(H))))).toEqual(handle(H));
  expect(parseBirth({ platform: "linux", value: "x", source: "handle" })).toBeNull();
});
