import { runOnOwnHerdr } from "./own-herdr.ts";
import { runScriptPart } from "./script-parts.ts";

await runOnOwnHerdr("file-viewer part 3", () => runScriptPart(3, 5, () => import("./file-viewer-regression.ts")));
