import { runOnOwnHerdr } from "./own-herdr.ts";

await runOnOwnHerdr("ui-regression's uploads part", async () => {
  process.env["UI_REGRESSION_PART"] = "uploads";
  await import("./ui-regression.ts");
});
