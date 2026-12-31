// How Bun's built-in type checker runs across Ovis's composite environment projects and test/tool configs:
// typecheck.ts runs them in parallel, and scripts/guards/tsconfig-flags.ts reads these lists to verify every
// tracked tsconfig is checked.

export const BUN_CHECK = [process.execPath, "check", "--no-script"];

/** Each environment's composite project, checked with `bun check -b` (no emit; incremental caches go into .tsbuild/). */
export const DECLARATION_BUILD = ["-b", "tsconfig.build.json"];

/** The projects typecheck.ts checks with `bun check -p` alongside the composite projects, each with its .tsbuild/ info name. */
export const TYPECHECK_PROJECTS = [["tsconfig.json", "base"], ["tsconfig.tools.json", "tools"], ["formal/tsconfig.json", "formal"], ["apps/desktop/tsconfig.json", "desktop"]] as const;
