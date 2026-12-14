import { runOnOwnHerdr } from "./own-herdr.ts";
import { runScriptPart } from "./script-parts.ts";

await runOnOwnHerdr("file-viewer part 5", () => runScriptPart(5, 5, () => import("./file-viewer-regression.ts")));
