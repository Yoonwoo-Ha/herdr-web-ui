import { runOnOwnHerdr } from "./own-herdr.ts";

await runOnOwnHerdr("ui-regression's queue part", async () => {
  process.env["UI_REGRESSION_PART"] = "queue";
  await import("./ui-regression.ts");
});
