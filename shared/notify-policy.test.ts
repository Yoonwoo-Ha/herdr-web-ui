import { describe, expect, it } from "bun:test";
import { paneWindowName, withWindowName } from "./notify-policy.ts";

const pane = { tab_id: "t2", workspace_id: "w1" };

describe("the window an alert names", () => {
  it("is the name herdr was given for it, and nothing while herdr names it by its place", () => {
    expect(paneWindowName(pane, [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }, { tab_id: "t2", workspace_id: "w1", label: " ship travel ", number: 2 }])).toBe("ship travel");
    expect(paneWindowName(pane, [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }, { tab_id: "t2", workspace_id: "w1", label: "2", number: 2 }])).toBeNull();
    expect(paneWindowName(pane, [{ tab_id: "t2", workspace_id: "w1", label: "", number: 2 }])).toBeNull();
    expect(paneWindowName(pane, [])).toBeNull();
  });

  it("is judged by the tab's place in its workspace, which herdr relabels when a tab before it closes", () => {
    // herdr 0.9.5: tabs 1, 2, 3; closing the first leaves { label: "1", number: 2 } and { label: "2", number: 3 }
    expect(paneWindowName(pane, [{ tab_id: "t9", workspace_id: "w2", label: "1", number: 1 }, { tab_id: "t2", workspace_id: "w1", label: "1", number: 2 }])).toBeNull();
    expect(paneWindowName(pane, [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 2 }, { tab_id: "t2", workspace_id: "w1", label: "2", number: 3 }])).toBeNull();
  });

  it("is none for herdr-core's Other terminals, whose tabs are named after their one terminal", () => {
    expect(paneWindowName({ tab_id: "hc-other:t8", workspace_id: "hc-other" }, [{ tab_id: "hc-other:t8", workspace_id: "hc-other", label: "t8", number: 1 }])).toBeNull();
  });

  it("is cut at the length Ovis lets a tab name have", () => {
    const named = paneWindowName({ tab_id: "t1", workspace_id: "w1" }, [{ tab_id: "t1", workspace_id: "w1", label: "漢".repeat(3_100), number: 1 }]);
    expect([...named!]).toHaveLength(80);
    expect(named!.endsWith("…")).toBe(true);
  });

  it("goes after the pane's own name, once, and never stands in for it", () => {
    expect(withWindowName("distark_config", "ovis")).toBe("distark_config · ovis");
    expect(withWindowName("ovis", "ovis")).toBe("ovis");
    expect(withWindowName("ovis ", "ovis")).toBe("ovis");
    expect(withWindowName("distark_config", null)).toBe("distark_config");
  });
});
