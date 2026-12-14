import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 2, () => import("./pane-mute-demo-regression.ts"));
