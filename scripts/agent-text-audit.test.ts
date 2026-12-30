import { describe, expect, it } from "bun:test";
import { lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkoutPaths, contextBytes, inventory, kindOf } from "./agent-text-audit.ts";
import { committedRepo } from "./test-git.ts";

describe("agent text", () => {
  it("keeps automatically loaded project guidance at zero bytes", () => {
    const paths = checkoutPaths();
    expect(paths).toContain("README.md");
    const context = contextBytes(paths, (path) => {
      const file = join(import.meta.dir, "..", path);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat || stat.isDirectory()) return "";
      if (!stat.isFile()) throw new Error(`Cannot measure ${path} as a regular file`);
      return readFileSync(file, "utf8");
    });
    expect([...context]).toEqual([]);
  });

  it("counts only active reviewer prose and nonempty instructions, including scoped and repeated rules", () => {
    const files: Record<string, string> = {
      "AGENTS.md": "  \n", "CLAUDE.md": "", "pkg/AGENTS.md": "é", "docs/helper.md": "a", "skills/demo/SKILL.md": "b",
      ".agents/skills/lint/SKILL.md": "c", ".claude/skills/check/README.md": "d", ".cursor/rules/page.mdc": "e",
      ".coderabbit.yaml": [
        "tone_instructions: Short.",
        "reviews:",
        "  path_instructions:",
        "    - {path: 'apps/**', instructions: 'one'}",
        "    - {path: 'apps/**', instructions: 'two'}",
        "knowledge_base:",
        "  code_guidelines:",
        "    filePatterns: ['missing.md', {files: 'docs/*.md', applyTo: 'apps/**'}]",
      ].join("\n"),
    };
    const measure = () => Object.fromEntries(contextBytes(Object.keys(files), (path) => files[path]!));
    const implicit = { "pkg/AGENTS.md": 2, ".agents/skills/lint/SKILL.md": 1, ".cursor/rules/page.mdc": 1 };
    expect(measure()).toEqual({
      ...implicit, ".coderabbit.yaml#tone": 6, ".coderabbit.yaml#apps/**": 6, ".coderabbit.yaml#docs/helper.md": 1,
    });
    files[".coderabbit.yaml"] = "knowledge_base: { code_guidelines: { enabled: false, filePatterns: ['**/*.md'] } }";
    expect(measure()).toEqual(implicit);
  });

  it("detects nested instructions and separates product skills from executable checks", () => {
    for (const path of [
      "AGENTS.md", "audit/agent-text/AGENTS.md", "packages/AGENTS.override.md", ".claude/CLAUDE.md", ".cursorrules",
      ".cursor/rules/review.mdc", "apps/web/.cursor/rules/client.md", ".github/copilot-instructions.md",
    ]) expect(kindOf(path)).toBe("instructions");
    expect(kindOf("skills/ovis-workspace/references/agents.md")).toBe("distributed-skill");
    expect(kindOf(".claude/skills/demo/README.md")).toBe("project-skill");
    expect(kindOf(".claude/skills/demo/check.ts")).toBe("skill-asset");
    expect(kindOf("apps/host/skills/walk.ts")).toBeUndefined();
    expect(kindOf("apps/fixture.rules")).toBeUndefined();
    expect(kindOf("audit/agent-text/scorecard.md")).toBe("document");
    expect(kindOf("scripts/agent-text-ablation/relay/README.md")).toBe("document");
    expect(kindOf(".coderabbit.yaml")).toBe("review");
    expect(kindOf("ovis-site/llms.txt")).toBe("document");
  });

  it("measures committed bytes separately from untracked, modified, deleted and ignored files", () => {
    const { repo } = committedRepo("agent-text-");
    try {
      writeFileSync(join(repo, ".gitignore"), "ignored.md\n");
      writeFileSync(join(repo, "ignored.md"), "ignored");
      writeFileSync(join(repo, "AGENTS.md"), "é\r\n");
      writeFileSync(join(repo, "README.md"), "new");
      expect(inventory("HEAD", repo)).toEqual([{ path: "README.md", kind: "document", bytes: 8 }]);
      expect(inventory(undefined, repo)).toEqual([
        { path: "AGENTS.md", kind: "instructions", bytes: 4 },
        { path: "README.md", kind: "document", bytes: 3 },
      ]);
      rmSync(join(repo, "README.md"));
      expect(inventory(undefined, repo)).toEqual([{ path: "AGENTS.md", kind: "instructions", bytes: 4 }]);
      expect(() => inventory("missing", repo)).toThrow();
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
