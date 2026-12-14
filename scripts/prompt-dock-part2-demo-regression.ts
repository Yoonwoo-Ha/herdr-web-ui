import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 5, () => import("./prompt-dock-demo-regression.ts"));
