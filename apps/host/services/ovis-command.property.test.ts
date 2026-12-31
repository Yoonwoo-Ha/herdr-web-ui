import { afterEach, expect, it, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { requestRuntimeSwitch } from "../herdr-core/runtime-choice.ts";
import { withTerminalCommand } from "../herdr-core/terminal-env.ts";
import { giveOvisCommand } from "./ovis-command.ts";

const undo: (() => void)[] = [];
afterEach(() => { for (const step of undo.splice(0).reverse()) step(); });

/** A home whose Ovis herdr installed as its plugin, with herdr on the PATH and no `ovis` command. */
function pluginPc() {
  const root = mkdtempSync(join(tmpdir(), "ovis-command-")), home = join(root, "home"), programs = join(root, "programs"), plugin = join(root, "plugin");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of [home, programs, join(plugin, "scripts")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(plugin, "scripts", "plugin.ts"), 'console.log("plugin", ...process.argv.slice(2));\n');
  writeFileSync(join(programs, "herdr"), `#!/bin/sh\n[ "$*" = "plugin list --json" ] && printf '%s' '${JSON.stringify({ result: { plugins: [{ plugin_id: "devswha.ovis", plugin_root: plugin }] } })}'\n`, { mode: 0o755 });
  writeFileSync(join(programs, "bun"), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  const said: string[] = [];
  for (const name of ["log", "error"] as const) { const spy = spyOn(console, name).mockImplementation((...words) => { said.push(words.join(" ")); }); undo.push(() => spy.mockRestore()); }
  const env = { HOME: home, SHELL: "/bin/sh", PATH: `${programs}:/usr/bin:/bin`, HERDR_PLUGIN_ROOT: plugin };
  return { home, programs, env, said, command: join(home, ".local", "bin", "ovis") };
}

it.skipIf(process.platform === "win32")("gives a herdr plugin's PC the installer's command, which finds that plugin and which the terminals are told of", async () => {
  const { env, command, home, said } = pluginPc();
  await giveOvisCommand(env);
  expect(said).toEqual([]);
  expect([readFileSync(command, "utf8").split("\n")[1], statSync(command).mode & 0o777]).toEqual(["# ovis launcher, written by install.sh", 0o755]);
  expect(readdirSync(join(home, ".local", "bin"))).toEqual(["ovis"]);
  const ran = Bun.spawnSync([command, "status", "--json"], { env, cwd: home });
  expect([ran.stdout.toString(), ran.stderr.toString()]).toEqual(["plugin status --json\n", ""]);
  expect(withTerminalCommand({ PATH: "/usr/bin" }, env)["OVIS_CLI"]).toBe(command);
  // a second move writes the same one again
  const first = readFileSync(command, "utf8");
  await giveOvisCommand(env);
  expect(readFileSync(command, "utf8")).toBe(first);
});

it.skipIf(process.platform === "win32")("leaves an ovis of the person's own as it is, there or elsewhere on their PATH", async () => {
  const there = pluginPc();
  mkdirSync(join(there.home, ".local", "bin"), { recursive: true });
  writeFileSync(there.command, "#!/bin/sh\n# mine\n", { mode: 0o755 });
  await giveOvisCommand(there.env);
  expect(readFileSync(there.command, "utf8")).toBe("#!/bin/sh\n# mine\n");
  expect(there.said.join("\n")).toContain("is not this installer's");
  const elsewhere = pluginPc();
  writeFileSync(join(elsewhere.programs, "ovis"), "#!/bin/sh\n# mine\n", { mode: 0o755 });
  await giveOvisCommand({ ...elsewhere.env, PATH: `${join(elsewhere.home, ".local", "bin")}:${elsewhere.env.PATH}` });
  expect(existsSync(elsewhere.command)).toBe(false);
  expect(elsewhere.said.join("\n")).toContain("another ovis on your PATH");
});

it.skipIf(process.platform === "win32")("writes none where the login shell does not say its PATH: an ovis of the person's could be on it", async () => {
  const { env, home, programs, said } = pluginPc();
  const shell = join(programs, "sh");
  writeFileSync(shell, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await giveOvisCommand({ ...env, SHELL: shell });
  expect(readdirSync(home)).toEqual([]);
  expect(said.join("\n")).toContain("The ovis command was not installed: the login shell did not say its PATH");
});

it("writes nothing for an Ovis that herdr did not install, nor on Windows", async () => {
  const { env, home } = pluginPc();
  await giveOvisCommand({ ...env, HERDR_PLUGIN_ROOT: undefined });
  await giveOvisCommand(env, "win32");
  expect(readdirSync(home)).toEqual([]);
});

it.skipIf(process.platform === "win32")("says so and goes on where the command cannot be written", async () => {
  const { env, home, said } = pluginPc();
  writeFileSync(join(home, ".local"), "a file");
  await giveOvisCommand(env);
  expect(said.join("\n")).toContain("no ovis command was installed");
});

it("prepares the command only for an available switch to core and never switches during a move (#8882)", async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom("herdr", "herdr-core", "unknown"), fc.boolean(), fc.boolean(), fc.constantFrom("free", "busy", "during"), async (target, available, switching, move) => {
    const events: string[] = [];
    let busy = move === "busy";
    const answer = await requestRuntimeSwitch({
      facts: () => ({ serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: available ? "herdr-core" : null, locked: null }),
      switching: () => switching,
      request: () => { events.push("switch"); return { ok: true }; },
    }, target, () => busy, async () => { events.push("command"); busy = move === "during"; });
    const prepare = target === "herdr-core" && available && !switching && move !== "busy";
    const blocked = move === "busy" || (prepare && move === "during");
    expect(events).toEqual([...prepare ? ["command"] : [], ...blocked ? [] : ["switch"]]);
    expect(answer.ok).toBe(!blocked);
  }), { examples: [["herdr-core", true, false, "free"], ["herdr-core", true, false, "busy"], ["herdr-core", true, false, "during"]] });
});

it.skipIf(process.platform === "win32")("preserves an ovis visible only on the interactive PATH and skips a switch probe that fails (#8882)", async () => {
  for (const interactive of ['export PATH="$HOME/.local/bin:$HOME/tools:$PATH"', "exit 1"]) {
    const { env, home, programs, command, said } = pluginPc();
    const shell = join(programs, "sh");
    mkdirSync(join(home, "tools"));
    writeFileSync(join(home, "tools", "ovis"), "#!/bin/sh\n# mine\n", { mode: 0o755 });
    // Keep the VM's profiles out of both probes, as if only .zshrc added ~/tools.
    writeFileSync(shell, `#!/bin/sh
[ "$1" = -l ] && shift
if [ "$1" = -i ]; then
  shift
  ${interactive}
fi
exec /bin/sh "$@"
`, { mode: 0o755 });
    await giveOvisCommand({ ...env, SHELL: shell });
    expect(existsSync(command)).toBe(false);
    expect(said.join("\n")).toContain(interactive === "exit 1" ? "did not say its PATH" : "another ovis on your PATH");
  }
});
