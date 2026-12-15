import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { source as gemini } from "./gemini.ts";
import type { AgentCommandContext } from "./index.ts";

const tempDir = (prefix: string) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));

function emptyContext(home: string, cwd: string | null = null): AgentCommandContext {
  return { home, cwd, repoRoot: cwd, env: null, roots: {} };
}

it("lists gemini builtins with descriptions", () => {
  expect(gemini.builtins.includes("help")).toBe(true);
  expect(gemini.builtins.includes("clear")).toBe(true);
  expect(gemini.builtins.includes("compress")).toBe(true);
  expect(gemini.builtins.includes("rewind")).toBe(true);
  expect(gemini.builtins.includes("bug")).toBe(true);
  expect(gemini.descriptions?.["help"]).toBe("Show help and available commands");
});

it("discovers user skills, extension skills, and project skills with precedence and normalization", () => {
  const home = tempDir("gemini-skills-home-");
  const cwd = tempDir("gemini-skills-work-");
  try {
    // 1. User skill with colons in name (~/.gemini/skills/my-skill/SKILL.md)
    const userSkillDir = join(home, ".gemini", "skills", "my-skill");
    mkdirSync(userSkillDir, { recursive: true });
    writeFileSync(
      join(userSkillDir, "SKILL.md"),
      `---\nname: "review:code"\ndescription: User code review\n---\n# Content`,
    );

    // 2. Extension skill in ~/.gemini/extensions/superpowers/skills/brainstorming/SKILL.md
    const extSkillDir = join(home, ".gemini", "extensions", "superpowers", "skills", "brainstorming");
    mkdirSync(extSkillDir, { recursive: true });
    writeFileSync(
      join(extSkillDir, "SKILL.md"),
      `---\nname: brainstorming\ndescription: Explore ideas\n---\n# Content`,
    );

    // 3. Project skill in <cwd>/.gemini/skills/my-proj-skill/SKILL.md
    const projSkillDir = join(cwd, ".gemini", "skills", "my-proj-skill");
    mkdirSync(projSkillDir, { recursive: true });
    writeFileSync(
      join(projSkillDir, "SKILL.md"),
      `---\nname: my-proj-skill\ndescription: A project skill\n---\n# Content`,
    );

    // 4. Competing skill: project defines "shared-tool" and user defines "shared-tool"
    const projSharedDir = join(cwd, ".agents", "skills", "shared-tool");
    mkdirSync(projSharedDir, { recursive: true });
    writeFileSync(
      join(projSharedDir, "SKILL.md"),
      `---\nname: shared-tool\ndescription: Project version of tool\n---\n# Content`,
    );

    const userSharedDir = join(home, ".agents", "skills", "shared-tool");
    mkdirSync(userSharedDir, { recursive: true });
    writeFileSync(
      join(userSharedDir, "SKILL.md"),
      `---\nname: shared-tool\ndescription: User version of tool\n---\n# Content`,
    );

    // 5. Root SKILL.md directly inside ~/.gemini/skills/SKILL.md
    writeFileSync(
      join(home, ".gemini", "skills", "SKILL.md"),
      `---\nname: root-user-skill\ndescription: Root level user skill\n---\n# Content`,
    );

    // 6. Invalid skill missing name/description frontmatter (should be rejected)
    const invalidSkillDir = join(cwd, ".gemini", "skills", "invalid-skill");
    mkdirSync(invalidSkillDir, { recursive: true });
    writeFileSync(
      join(invalidSkillDir, "SKILL.md"),
      `# Only markdown heading, no frontmatter`,
    );

    const commands = gemini.discover(emptyContext(home, cwd));

    // Root SKILL.md is discovered
    const rootSkill = commands.find((c) => c.name === "root-user-skill");
    expect(rootSkill).toBeDefined();
    expect(rootSkill?.description).toBe("Root level user skill");
    expect(rootSkill?.origin).toBe("user");

    // Invalid skill without frontmatter name and description is rejected
    const invalidSkill = commands.find((c) => c.name === "invalid-skill");
    expect(invalidSkill).toBeUndefined();

    // User skill: colons normalized to hyphen, origin is user
    const userSkill = commands.find((c) => c.name === "review-code");
    expect(userSkill).toBeDefined();
    expect(userSkill?.description).toBe("User code review");
    expect(userSkill?.source).toBe("skill");
    expect(userSkill?.origin).toBe("user");

    // Extension skill: offers qualified row, no bare alias
    const extNamespaced = commands.find((c) => c.name === "superpowers:brainstorming");
    expect(extNamespaced).toBeDefined();
    expect(extNamespaced?.description).toBe("[superpowers] Explore ideas");
    expect(extNamespaced?.source).toBe("skill");
    expect(extNamespaced?.origin).toBe("plugin");

    const extBare = commands.find((c) => c.name === "brainstorming");
    expect(extBare).toBeUndefined();

    // Project skill: origin is project
    const projSkill = commands.find((c) => c.name === "my-proj-skill");
    expect(projSkill).toBeDefined();
    expect(projSkill?.description).toBe("A project skill");
    expect(projSkill?.source).toBe("skill");
    expect(projSkill?.origin).toBe("project");

    // Precedence: Project version overrides user version
    const shared = commands.find((c) => c.name === "shared-tool");
    expect(shared).toBeDefined();
    expect(shared?.description).toBe("Project version of tool");
    expect(shared?.origin).toBe("project");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("resolves skill overrides before qualifying extension names and skips disabled skills", () => {
  const home = tempDir("gemini-enabled-");
  try {
    const base = join(home, ".gemini");
    const extensions = join(base, "extensions");
    const skill = (dir: string, name: string) => {
      mkdirSync(join(dir, "skills", name), { recursive: true });
      writeFileSync(join(dir, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: Run ${name}\n---\n`);
    };
    skill(base, "shared");
    skill(base, "unused");
    skill(join(extensions, "tools"), "shared");
    skill(join(extensions, "tools"), "inspect");
    skill(join(extensions, "off"), "hidden");
    writeFileSync(join(base, "settings.json"), JSON.stringify({ skills: { disabled: ["UNUSED"] } }));
    writeFileSync(join(extensions, "extension-enablement.json"), JSON.stringify({ off: { overrides: ["!/*"] } }));
    expect(gemini.discover(emptyContext(home)).map((row) => row.name).sort()).toEqual(["shared", "tools:inspect"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
