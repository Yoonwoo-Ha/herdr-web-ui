import { afterEach, expect, it, mock, spyOn } from "bun:test";
import type { PanePromptResponse, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import * as codex from "../approvals/codex.ts";
import { SOURCE } from "../approvals/codex-server-wire.ts";
import { ApprovalHub } from "../approvals/hub.ts";
import * as herdr from "../herdr/client.ts";
import { handlePromptRequest } from "./prompt.ts";

afterEach(() => mock.restore());

const screen = `
Would you like to run the following command?

Environment: local
$ echo test

› 1. Yes, proceed (y)
  2. No, and tell Codex what to do differently (esc)

Press enter to confirm or esc to cancel
`;

it.each(["before answer", "before key", "same selection", "held request"])("checks a Codex approval against the selection that showed it (%s)", async when => {
  const paneId = crypto.randomUUID();
  const approvals = new ApprovalHub("unused", []);
  const delivered: string[] = [];
  if (when === "held request") approvals.hold(paneId, SOURCE, { dialog: "command", command: "echo test", description: null },
    decision => { if (decision) delivered.push(decision); });
  let selection = "first";
  spyOn(codex, "servedSelection").mockImplementation(() => ({ threadId: "thread", selection }));
  spyOn(herdr, "sessionSnapshot").mockImplementation(async () => ({ panes: [{
    pane_id: paneId, terminal_id: "term", agent: "codex", agent_status: "blocked",
    agent_session: { agent: "codex", source: "ovis:codex", kind: "id", value: "thread", selection },
  }] }) as SessionSnapshot);
  spyOn(herdr, "paneRead").mockResolvedValue({ text: screen } as Awaited<ReturnType<typeof herdr.paneRead>>);
  spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _path, guard) => {
    if (when === "before key") selection = "resumed";
    if (guard && !guard()) throw new herdr.HerdrError("cancelled", "The card changed");
    delivered.push(...keys);
  });
  const url = new URL(`http://localhost/api/pane/prompt?pane_id=${paneId}`);
  const shown = async () => ((await (await handlePromptRequest(new Request(url), url, { approvals }))!.json()) as PanePromptResponse).prompt!;
  const original = await shown();
  expect(original.kind).toBe("approval");
  expect((await shown()).id).toBe(original.id);
  if (when === "held request") expect(original.id).toEndWith(`.${approvals.held(paneId)[0]!.id}`);
  if (when === "before answer" || when === "held request") selection = "resumed";
  const answer = new URL("http://localhost/api/pane/prompt/answer");
  const response = await handlePromptRequest(new Request(answer, {
    method: "POST", body: JSON.stringify({ pane_id: paneId, prompt_id: original.id, option_index: 0 }),
  }), answer, { approvals });
  expect(response!.status).toBe(when === "same selection" ? 200 : 409);
  expect(delivered).toEqual(when === "same selection" ? ["enter"] : []);
});
