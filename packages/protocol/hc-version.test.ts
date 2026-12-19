import { expect, it } from "bun:test";
import { hcCliVersion, supportedHcVersion } from "./hc-version.ts";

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
