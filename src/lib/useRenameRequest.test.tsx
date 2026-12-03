import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "./page.fixture.ts";
import { useRenameRequest, type RenameRequest } from "./useRenameRequest.ts";

describe("useRenameRequest", () => {
  let page: Page;
  let shown: RenameRequest | null;
  let ask: (machineId: string, paneId: string) => void;

  function Probe({ machineId, paneId }: { machineId: string; paneId: string | null }) {
    const { renameRequest, requestRename } = useRenameRequest(machineId, paneId);
    shown = renameRequest;
    ask = requestRename;
    return null;
  }

  beforeEach(() => {
    page = openPage();
    shown = null;
  });
  afterEach(async () => { await page.close(); });

  it("drops a request for another pane when the selection moves", async () => {
    await page.render(<Probe machineId="local" paneId="a" />);
    await act(async () => ask("local", "a"));
    expect(shown).toEqual({ machineId: "local", paneId: "a" });
    await page.render(<Probe machineId="local" paneId="b" />);
    expect(shown).toBeNull();
  });

  it("keeps a request asked for the pane being selected, as a sidebar row's menu asks it with the pick (#4250)", async () => {
    await page.render(<Probe machineId="local" paneId="a" />);
    await act(async () => ask("remote", "b"));
    await page.render(<Probe machineId="remote" paneId="b" />);
    expect(shown).toEqual({ machineId: "remote", paneId: "b" });
  });
});
