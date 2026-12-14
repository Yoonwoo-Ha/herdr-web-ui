import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 3, () => import("./agent-skill-menu-demo-regression.ts"));
