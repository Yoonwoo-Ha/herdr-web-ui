import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 2, () => import("./sidebar-machine-layout-demo-regression.ts"));
