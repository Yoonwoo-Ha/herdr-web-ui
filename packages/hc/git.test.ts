import { expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitLook } from "./git.ts";

it("takes macOS's own git for one only where the developer tools are: asks again five seconds after a no, and never after a yes", () => {
  const folder = mkdtempSync(join(tmpdir(), "ovis-git-")), select = join(folder, "xcode-select"), asked = join(folder, "asked"), tools = join(folder, "tools");
  writeFileSync(select, `#!/bin/sh\necho "$*" >> '${asked}'\n[ -e '${tools}' ] || exit 2\n`, { mode: 0o755 });
  try {
    const mac = gitLook("darwin", select), own = "/usr/bin/git";
    expect([mac(null, 0), mac("/opt/homebrew/bin/git", 0), gitLook("linux", select)(own, 0)]).toEqual([false, true, true]);
    expect(existsSync(asked)).toBe(false);
    expect([mac(own, 0), mac(own, 4_999)]).toEqual([false, false]);
    writeFileSync(tools, "");
    expect([mac(own, 4_999), mac(own, 5_000), mac(own, 60_000)]).toEqual([false, true, true]);
    expect(readFileSync(asked, "utf8")).toBe("-p\n-p\n");
  } finally { rmSync(folder, { recursive: true }); }
});
