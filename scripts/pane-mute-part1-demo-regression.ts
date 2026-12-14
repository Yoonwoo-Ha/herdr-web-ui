import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 2, () => import("./pane-mute-demo-regression.ts"));
