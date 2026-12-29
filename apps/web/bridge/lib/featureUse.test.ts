import { expect, test } from "bun:test";
import type { TelemetryCounter } from "../../../../packages/protocol/telemetry.ts";
import { countRequest, onFeatureUse } from "./featureUse.ts";

test("a feature is counted once this PC's server did it: not when refused, only looked at, or asked of another PC", () => {
  const told: TelemetryCounter[] = [];
  onFeatureUse((name) => told.push(name));
  try {
    countRequest("POST", "/api/pane/model", true);
    countRequest("POST", "/api/browser-panels/panel-1/control/input", true);
    countRequest("POST", "/api/pane/model", false);
    countRequest("GET", "/api/pane/model", true);
    countRequest(undefined, "/api/pane/model", true);
    countRequest("POST", "/api/machines/other-pc/pane/model", true);
    countRequest("POST", "/api/machines/other-pc/browser-panels/panel-1/control/input", true);
    expect(told).toEqual(["model_change", "browser_takeover"]);
  } finally { onFeatureUse(() => {}); }
});
