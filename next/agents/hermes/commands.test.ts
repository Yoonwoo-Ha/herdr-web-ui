import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

if (!process.env["HERMES_FIXTURE_CHILD"]) it("discovers Hermes commands, bundles, trusted project skills and external skills", async () => {
  const root = mkdtempSync(join(tmpdir(), "hermes-commands-")), home = join(root, "hermes"), project = join(root, "project"), external = join(root, "external");
  mkdirSync(join(home, "skills", "mine"), { recursive: true }); mkdirSync(join(home, "skill-bundles"), { recursive: true }); mkdirSync(join(project, ".git"), { recursive: true }); mkdirSync(join(project, ".hermes", "skills", "trusted"), { recursive: true }); mkdirSync(join(external, "outside"), { recursive: true });
  writeFileSync(join(home, "config.yaml"), `skills:\n  trusted_project_dirs: [${project}]\n  external_dirs: [${external}]\nquick_commands:\n  doctor:\n    description: Run doctor\n`);
  for (const path of [join(home, "skills", "mine", "SKILL.md"), join(project, ".hermes", "skills", "trusted", "SKILL.md"), join(external, "outside", "SKILL.md")]) writeFileSync(path, "---\ndescription: Skill\n---\nbody\n");
  writeFileSync(join(home, "skill-bundles", "work.yaml"), "name: Work Pack\nskills: [mine, trusted]\ndescription: Pack\n");
  const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, HERMES_HOME: home, HOME: root, HERMES_FIXTURE_CHILD: "1" }, stdout: "pipe", stderr: "pipe" });
  try {
    expect(await child.exited).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

if (process.env["HERMES_FIXTURE_CHILD"]) {
  const root = process.env.HOME!, project = join(root, "project");
  const { commands } = await import("./commands.ts"), names = (await commands(join(project, "src"))).map(({ name }) => name);
  if (!["doctor", "work-pack", "mine", "trusted", "outside"].every((name) => names.includes(name))) process.exit(1);
}
