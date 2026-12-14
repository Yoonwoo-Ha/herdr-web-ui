import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 3, () => import("./agent-skill-menu-demo-regression.ts"));
