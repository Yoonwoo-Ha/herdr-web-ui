import { expect, it } from "bun:test";
import { HC_UPDATE_FIRST, HC_UPDATE_REQUIRED, hcCliVersion, hcUpdateFirst, MIN_HC_VERSION, readHcRefusal, supportedHcVersion } from "./hc-version.ts";

it("identifies hc independently of whether its version can run", () => {
  expect(hcCliVersion("hc 0.1.22")).toBe("0.1.22");
  expect(hcCliVersion("hc 0.1.23-rc.1+build.2 (linux)")).toBe("0.1.23-rc.1+build.2");
  expect(hcCliVersion("hc 0.1.23\r\n")).toBe("0.1.23");
  for (const output of ["hc 0.1", "other 0.1.23", "other\nhc 0.1.23", "hc 0.1.23/other"]) expect(hcCliVersion(output)).toBeNull();
});

it("accepts the hc minimum and newer releases in numeric order", () => {
  for (const version of ["0.1.23", "0.1.23+build.1", "0.1.24-beta.1", "0.1.100", "0.2.0", "1.0.0"]) {
    expect(supportedHcVersion(version), version).toBe(true);
  }
  for (const version of ["0.1.17", "0.1.18", "0.1.22", "0.1.23-rc.1", "0.1", "hc 0.1.23", "unreadable", "0.1.23garbage", "", undefined, null, 1]) {
    expect(supportedHcVersion(version), String(version)).toBe(false);
  }
});

it("reads the version an update's error asks for, whatever stands around it, and only a version", () => {
  expect(readHcRefusal(HC_UPDATE_REQUIRED)).toBe(MIN_HC_VERSION);
  expect(readHcRefusal(`/home/somebody/.bun/bin/bun --bun run failed: $ bun scripts/typecheck.ts\n${HC_UPDATE_FIRST}`)).toBe(MIN_HC_VERSION);
  expect(readHcRefusal(hcUpdateFirst("0.2.7"))).toBe("0.2.7");
  expect(readHcRefusal("Ovis needs herdr-core /home/somebody or newer.")).toBeNull();
});
