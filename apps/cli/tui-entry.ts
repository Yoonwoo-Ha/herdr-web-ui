/**
 * The compiled binary's entry `tui` (apps/cli/main.ts): Ovis's terminal screen, apps/tui/main.ts. apps/cli/main.ts reaches it
 * through this file because no string under server/ may hold a path with `/tui/` in it (apps/host/catalog.conventions.test.ts
 * keeps OpenCode's `/tui/...` routes out of the server), and the binary carries only what a literal import names.
 */
import "../tui/main.ts";
