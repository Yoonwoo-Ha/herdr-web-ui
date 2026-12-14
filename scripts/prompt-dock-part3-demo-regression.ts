import { runScriptPart } from "./script-parts.ts";

await runScriptPart(3, 5, () => import("./prompt-dock-demo-regression.ts"));
