/**
 * Imported first by every entry point a process tree starts from, before any module reads its settings: a setting this
 * process was started with under its name from before the rename (legacy-env.ts) moves to its OVIS_* name.
 */
import { adoptLegacyEnv, logRenamed } from "./legacy-env.ts";

logRenamed(adoptLegacyEnv(process.env));
