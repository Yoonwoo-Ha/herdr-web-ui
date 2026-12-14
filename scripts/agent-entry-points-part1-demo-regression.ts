import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 2, () => import("./agent-entry-points-demo-regression.ts"));
