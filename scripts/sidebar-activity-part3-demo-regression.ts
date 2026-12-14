import { runScriptPart } from "./script-parts.ts";

await runScriptPart(3, 3, () => import("./sidebar-activity-demo-regression.ts"));
