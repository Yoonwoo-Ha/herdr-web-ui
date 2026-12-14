import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 2, () => import("./agent-entry-points-demo-regression.ts"));
