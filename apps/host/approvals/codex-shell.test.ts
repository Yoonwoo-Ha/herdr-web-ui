import { expect, it } from "bun:test";
import { readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { CODEX_SHELL_HOST } from "../herdr-core/codex-shell-hook.ts";
import { launchFolder } from "./codex-server-wire.ts";
import { isCodexShellLaunch, prepareCodexShellLaunch, writeCodexLauncher } from "./codex-shell.ts";

const unix = it.skipIf(process.platform === "win32");

unix("ties shell launch ownership to the host process and the exact private launch directory", () => {
  withTempDir("cs-", (tmp) => {
    const dir = dirname(prepareCodexShellLaunch([], "0.171.0", tmp)!);
    expect(launchFolder(dir)).toBe(true);
    expect(isCodexShellLaunch(dir)).toBe(true);
    expect(isCodexShellLaunch(dirname(writeCodexLauncher([], tmp)!))).toBe(false);
    expect(isCodexShellLaunch(dirname(writeCodexLauncher([], tmp, "a different host")!))).toBe(false);
    const moved = dir + "-moved";
    renameSync(dir, moved);
    expect(launchFolder(moved)).toBe(true);
    expect(isCodexShellLaunch(moved)).toBe(false);
  });
});

unix("creates no launch for an unknown version, an unsupported argv or an unavailable temp folder", () => {
  withTempDir("cs-", (tmp) => {
    expect(prepareCodexShellLaunch([], "unknown", tmp)).toBeNull();
    expect(prepareCodexShellLaunch(["exec", "go"], "0.171.0", tmp)).toBeNull();
    expect(prepareCodexShellLaunch([], "0.171.0", join(tmp, "missing"))).toBeNull();
    expect(readdirSync(tmp)).toEqual([]);
  });
});

unix("the server's codex-shell entry hands the host a marked launcher without passing the host id to Codex", async () => {
  await withTempDir("cs-", async (tmp) => {
    const bin = join(tmp, "codex");
    writeFileSync(bin, '#!/bin/sh\n[ "$1" = --version ] && [ -z "$OVIS_CODEX_HOST" ] && echo "codex-cli 0.171.0"\n', { mode: 0o700 });
    const entry = join(import.meta.dir, "../../cli/main.ts");
    const child = Bun.spawn([process.execPath, entry, "codex-shell", bin], {
      env: { PATH: `${tmp}:/usr/bin:/bin`, TMPDIR: tmp, OVIS_CODEX_HOST: CODEX_SHELL_HOST }, stdin: "ignore", stdout: "pipe",
    });
    const program = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    expect(program).toEndWith("/launch");
    expect(isCodexShellLaunch(dirname(program))).toBe(true);
  });
});
