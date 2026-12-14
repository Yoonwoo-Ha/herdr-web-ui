import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 3, () => import("./sidebar-declutter-demo-regression.ts"));
