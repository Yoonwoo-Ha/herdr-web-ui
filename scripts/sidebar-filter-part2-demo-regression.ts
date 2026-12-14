import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 3, () => import("./sidebar-filter-demo-regression.ts"));
