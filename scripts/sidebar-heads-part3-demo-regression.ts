import { runScriptPart } from "./script-parts.ts";

await runScriptPart(3, 3, () => import("./sidebar-heads-demo-regression.ts"));
