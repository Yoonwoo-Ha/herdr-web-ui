import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 2, () => import("./theme-first-paint-demo-regression.ts"));
