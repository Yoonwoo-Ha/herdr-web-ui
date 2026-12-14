import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 2, () => import("./sidebar-split-demo-regression.ts"));
