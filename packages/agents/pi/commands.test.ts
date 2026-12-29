import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commands } from "./commands.ts";

it("leaves out the skills that the settings take out", async () => {
  const root = mkdtempSync(join(tmpdir(), "commands-")), before = process.env["PI_CODING_AGENT_DIR"];
  const write = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  for (const name of ["shown", "hidden", "old-one"]) write(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: About it\n---\n`);
  write("settings.json", JSON.stringify({ skills: ["-./skills/hidden", "!skills/old-*", "more"] }));
  process.env["PI_CODING_AGENT_DIR"] = root;
  try {
    expect((await commands(root)).map(({ name }) => name).filter((name) => /shown|hidden|old/.test(name))).toEqual(["skill:shown"]);
  } finally {
    if (before === undefined) delete process.env["PI_CODING_AGENT_DIR"]; else process.env["PI_CODING_AGENT_DIR"] = before;
    rmSync(root, { recursive: true });
  }
});

it("offers what the settings name besides, and what lies in a trusted project up to its top", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "commands-"))), before = process.env["PI_CODING_AGENT_DIR"], shop = join(root, "shop"), web = join(shop, "apps", "web");
  const write = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  const skill = (file: string): void => write(file, "---\ndescription: Written here\n---\n");
  const offered = async (settings: object, trust: object = {}): Promise<string[]> => { write("pi/settings.json", JSON.stringify(settings)); write("pi/trust.json", JSON.stringify(trust)); return (await commands(web)).filter(({ about }) => about === "Written here").map(({ name }) => name).sort(); };
  mkdirSync(web, { recursive: true }); mkdirSync(join(shop, ".git"));
  for (const file of ["pi/skills/own/SKILL.md", "pi/skills/loose.md", "pi/skills/taken/SKILL.md", "more/one/SKILL.md", "more/two/SKILL.md", "single/SKILL.md", "note.md", "set-a/x/SKILL.md", "set-b/y/SKILL.md", "shop/.pi/skills/top/SKILL.md", "shop/apps/web/.pi/skills/near/SKILL.md", "shop/.agents/skills/shared/SKILL.md"]) skill(file);
  write("pi/skills/README.md", "It says nothing of itself.");
  process.env["PI_CODING_AGENT_DIR"] = join(root, "pi");
  try {
    expect(await offered({})).toEqual(["skill:loose", "skill:own", "skill:taken"]);
    expect(await offered({ skills: ["../more", "../single", join(root, "note.md"), "../set-*", "../nowhere", "-../more/two", "-skills/taken", "!skills/loose.md"] })).toEqual(["skill:note", "skill:one", "skill:own", "skill:single", "skill:x", "skill:y"]);
    // one that is forced comes back
    expect(await offered({ skills: ["-skills/taken", "+skills/taken"] })).toEqual(["skill:loose", "skill:own", "skill:taken"]);
    expect(await offered({}, { [shop]: true })).toEqual(["skill:loose", "skill:near", "skill:own", "skill:shared", "skill:taken", "skill:top"]);
    // a pattern may go any way down, or be one for the whole disk: that ends by itself
    write("deep/a/b/c/far/SKILL.md", "---\ndescription: Written here\n---\n");
    expect(await offered({ skills: ["../deep/**/far"] })).toEqual(["skill:far", "skill:loose", "skill:own", "skill:taken"]);
    // a link beside the folder it leads to is a way of its own, and one that leads round ends
    skill("links/target/SKILL.md"); symlinkSync(join(root, "links/target"), join(root, "links/alias"), "junction"); symlinkSync(join(root, "links"), join(root, "links/round"), "junction");
    expect(await offered({ skills: ["../links/alias*/SKILL.md"] })).toEqual(["skill:alias", "skill:loose", "skill:own", "skill:taken"]);
    expect(await offered({ skills: ["../links/alias"] })).toEqual(["skill:alias", "skill:loose", "skill:own", "skill:taken"]);
    // a hidden folder is meant where the pattern says so, and by its path
    skill("repos/one/.agents/skills/kept/SKILL.md"); skill("repos/one/.other/skills/unmeant/SKILL.md"); skill(".secret/SKILL.md");
    expect(await offered({ skills: ["../repos/*/.agents/skills/*", "../repos/*/*/skills/unmeant", "../.secret"] })).toEqual(["skill:.secret", "skill:kept", "skill:loose", "skill:own", "skill:taken"]);
    // a skill that says nothing of itself, or is taken out, is one all the same: what lies in it is no other
    write("mute/SKILL.md", "Nothing."); skill("mute/child/SKILL.md"); skill("more/one/child/SKILL.md");
    expect(await offered({ skills: ["../mute", "../more/one", "-../more/one"] })).toEqual(["skill:loose", "skill:own", "skill:taken"]);
    expect(await offered({ skills: ["/**/nothing-is-called-so-*"] })).toEqual(["skill:loose", "skill:own", "skill:taken"]);
  } finally {
    if (before === undefined) delete process.env["PI_CODING_AGENT_DIR"]; else process.env["PI_CODING_AGENT_DIR"] = before;
    rmSync(root, { recursive: true });
  }
}, 15_000);
