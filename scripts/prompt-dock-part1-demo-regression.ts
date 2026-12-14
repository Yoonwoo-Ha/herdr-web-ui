import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 5, () => import("./prompt-dock-demo-regression.ts"));
