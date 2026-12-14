import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 5, () => import("./device-security-demo-regression.ts"));
