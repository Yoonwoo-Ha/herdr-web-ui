import { runOnOwnHerdr } from "./own-herdr.ts";
import { runScriptPart } from "./script-parts.ts";

await runOnOwnHerdr("file-viewer part 1", () => runScriptPart(1, 5, () => import("./file-viewer-regression.ts")));
