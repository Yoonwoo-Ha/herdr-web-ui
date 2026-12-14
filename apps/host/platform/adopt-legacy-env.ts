/**
 * Imported first by every entry point a process tree starts from, before any module reads its settings: a setting this
 * process was started with under its name from before the rename (legacy-env.ts) moves to its OVIS_* name.
 */
import { adoptLegacyEnv, legacyLauncherStart, logRenamed } from "./legacy-env.ts";

/** The checkout and state dir of a launcher from before the rename that started this process, read before the move. */
export const legacyLaunch = legacyLauncherStart(process.env);

logRenamed(adoptLegacyEnv(process.env));
