import { runScriptPart } from "./script-parts.ts";

await runScriptPart(3, 3, () => import("./push-health-demo-regression.ts"));
