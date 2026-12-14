import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 3, () => import("./sidebar-filter-demo-regression.ts"));
