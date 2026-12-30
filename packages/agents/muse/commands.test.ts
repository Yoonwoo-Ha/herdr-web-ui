import { expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { commands } from "./commands.ts";

it.skipIf(process.platform === "win32")("offers the skills that Muse says are on, but for those that only the model may take", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "muse-commands-"))), names = ["HOME", "PATH", "SHELL", "XDG_CONFIG_HOME", "XDG_DATA_HOME"], before = names.map((name) => process.env[name]);
  const put = (file: string, text: string): string => { const at = join(home, file); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); return at; };
  const skill = (at: string, more = ""): void => { put(`${at}/SKILL.md`, `---\nname: one\n${more}---\n`); };
  const told = (name: string, path: string, scope = "user", more = {}): object => ({ name, description: `Does\n ${name}`, short_description: null, scope, path: `${path}/SKILL.md`, activation: "on", ...more });
  skill(".agents/skills/tidy"); skill(".agents/skills/quiet", "user-invocable: false\n"); skill(".config/muse/skills/own", "user-invocable: false\n"); skill("shop/.agents/skills/near", "user-invocable: false\n"); skill(".local/share/muse/skills/bundled/3f/inner", "user-invocable: false\n");
  const skills = [
    told("plan", "bundled://plan", "bundled", { short_description: "Comes with it" }), told("inner", "bundled://inner", "bundled"), told("tidy", "$HOME/.agents/skills/tidy"), told("quiet", "$HOME/.agents/skills/quiet"),
    told("own", "$CONFIG_DIR/skills/own"), told("near", ".agents/skills/near", "project"), told("grill", "$HOME/.agents/skills/grill", "user", { activation: "off" }), told("plan", "$HOME/.agents/skills/plan"),
  ];
  // it says too in which folder it was asked, and that it is to look for no new version
  chmodSync(put("bin/muse", `#!/bin/sh\necho "$PWD $MUSE_NO_AUTO_UPDATE $*" > ${JSON.stringify(join(home, "asked"))}\ncat <<'END'\n${JSON.stringify({ skills })}\nEND\n`), 0o755);
  Object.assign(process.env, { HOME: home, SHELL: "/bin/sh", PATH: [join(home, "bin"), process.env["PATH"]].join(delimiter) });
  delete process.env["XDG_CONFIG_HOME"]; delete process.env["XDG_DATA_HOME"];
  try {
    const all = await commands(join(home, "shop"));
    expect((await Bun.file(join(home, "asked")).text()).trim()).toBe(`${join(home, "shop")} 1 skills list --json --trust-workspace --workspace ${join(home, "shop")}`);
    expect(all.filter(({ name }) => /^(?:tidy|quiet|own|near|inner|grill)$/.test(name))).toEqual([{ name: "tidy", about: "Does tidy" }]);
    // a person's own one stands before one that comes with it
    expect(all.filter(({ name }) => name === "plan")).toEqual([{ name: "plan", about: "Does plan" }]);
    expect(all.map(({ name }) => name)).toEqual(expect.arrayContaining(["new", "compact", "rewind"]));
  } finally {
    for (const [at, name] of names.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
    rmSync(home, { recursive: true });
  }
});
