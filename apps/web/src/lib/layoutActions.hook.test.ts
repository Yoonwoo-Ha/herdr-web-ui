import { expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { ApiError } from "@ovis/sdk/host";
import * as api from "./api.ts";
import { layoutActions } from "./layoutActions.ts";
import { openPage } from "./page.fixture.ts";
import { useLayoutNotice, useLayoutRefused } from "./useLayoutNotice.ts";

it("shows a split shortcut's conflict without opening another shell", async () => {
  const page = openPage();
  const detail = "The shell started but its placement changed.";
  const split = spyOn(api, "splitPane").mockRejectedValue(new ApiError("/api/pane/split", 409, detail, "layout_not_saved"));
  function Probe() {
    const { layoutNotice, setLayoutNotice } = useLayoutNotice();
    const { splitPane } = layoutActions({
      selectedPaneId: "t1", paneSplits: true, offer: { split: true, arrange: true },
      selection: { current: { machineId: "desk", paneId: "t1", generation: 1 } },
      roster: { current: null }, load() {}, selectPane() {},
      layoutRefused: useLayoutRefused(setLayoutNotice, key => key),
    });
    return createElement("button", { onClick: () => splitPane?.("down") }, layoutNotice);
  }
  try {
    await page.render(createElement(Probe));
    const button = page.window.document.querySelector("button");
    await act(async () => { button?.click(); });
    expect(button?.textContent).toBe(detail);
    expect(split).toHaveBeenCalledTimes(1);
  } finally {
    split.mockRestore();
    await page.close();
  }
});
