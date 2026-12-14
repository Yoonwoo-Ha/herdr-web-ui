import { runScriptPart } from "./script-parts.ts";

await runScriptPart(5, 5, () => import("./prompt-dock-demo-regression.ts"));
