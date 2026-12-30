import { expect, it } from "bun:test";
import { libraryHint, missingLibraries, sandboxHint } from "./chrome-diagnostics.ts";

it("diagnoses Chrome startup and ldd failures and suggests only known packages", () => {
  const missing = missingLibraries(" libnss3.so => not found\n libasound.so.2 => not found\n libnss3.so => not found\n mystery.so => not found\nlibz.so => /lib/libz.so");
  expect(missing).toEqual(["libnss3.so", "libasound.so.2", "mystery.so"]);
  expect(missingLibraries("chrome: error while loading shared libraries: libgbm.so.1: cannot open shared object file")).toEqual(["libgbm.so.1"]);
  expect(libraryHint(missing, 'ID=ubuntu\nVERSION_ID="24.04"')).toEndWith("apt install libnss3 libasound2t64");
  expect(libraryHint(missing, 'ID=almalinux\nID_LIKE="rhel fedora"')).toEndWith("dnf install nss alsa-lib");
  expect(libraryHint(missing, "ID=arch")).toEndWith("pacman -S nss alsa-lib");
  expect(sandboxHint(true)).toMatch(/AppArmor.*userns.*unsafe/);
  expect(sandboxHint(false)).not.toContain("AppArmor");
});
