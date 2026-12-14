import { runOnOwnHerdr } from "./own-herdr.ts";
import { runScriptPart } from "./script-parts.ts";

await runOnOwnHerdr("recent-folders part 1", () => runScriptPart(1, 2, () => import("./recent-folders-regression.ts")));
