import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 3, () => import("./push-health-demo-regression.ts"));
