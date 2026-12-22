import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { NO_AGENT_MESSAGE } from "../../../../packages/protocol/submit-outcome.ts";
import { submitNote } from "./compose.ts";
import { COMPOSER_JA } from "./i18n/composer.ja.ts";
import { COMPOSER_KO } from "./i18n/composer.ko.ts";
import { COMPOSER_ZH } from "./i18n/composer.zh.ts";
import { PendingMessageStore, pendingMessages } from "./pendingMessages.ts";
import { paneLifetimes } from "./paneLifetime.ts";
import { replyComments, replyCommentsKey } from "./replyComments.ts";
import { forgetWaitingSends, waitingKey } from "./sentWaiting.ts";
import { useComposerSends, type ComposerSendsDeps } from "./useComposerSends.ts";
import { useTerminalSends, type TerminalSendsDeps } from "./useTerminalSends.ts";
import { installFakeSockets, liveClient } from "./ws.fixture.ts";

installFakeSockets();

const PANE = "w1:p1", FEATURES = ["submit", "pending-input", "pending-hold", "agent-only"];
const owner = paneStorageId("local", PANE);
beforeEach(() => {
  const data = new Map<string, string>(), storage = paneLifetimes.paneStorage;
  spyOn(storage, "getItem").mockImplementation((key) => data.get(key) ?? null);
  spyOn(storage, "setItem").mockImplementation((key, value) => { data.set(key, value); });
  spyOn(storage, "removeItem").mockImplementation((key) => { data.delete(key); });
});
afterEach(() => { mock.restore(); forgetWaitingSends(waitingKey("local", PANE)); });

/** Chat's own two send hooks over a real socket of a PC that takes `features`, on a pane where the page sees `agent`. */
function chat(agent: string | null, features = FEATURES) {
  const connection = liveClient(features);
  let composer!: ReturnType<typeof useComposerSends>, terminal!: ReturnType<typeof useTerminalSends>;
  const shared = {
    agent, machineId: "local", paneId: PANE, paneRef: { current: PANE }, socketRef: { current: connection.client }, secretRef: { current: null },
    heldRef: { current: false }, draftHeldForRef: { current: null }, stillOpenRef: { current: null },
    sessionRef: { current: { epoch: 1, acceptPending: () => {} } },
  };
  function Chat() {
    terminal = useTerminalSends({
      ...shared, termRef: { current: { modes: { bracketedPasteMode: true }, scrollToBottom: () => {}, noteTyping: () => {}, buffer: { active: { baseY: 0, cursorY: 0 } } } }, onImmediateSubmit: () => {}, onChatSuggestion: () => {},
      redrawGreeting: () => {}, setChatSent: () => {}, setChatUnsent: () => {}, setChatRefresh: () => {}, submitRetention: null, pendingSubmissionsRef: { current: new Set() },
      pendingEpochRef: { current: 1 }, releaseRef: { current: () => {} }, reassertIfStaleRef: { current: () => {} }, cancelTouchRef: { current: () => {} },
      followCursorRef: { current: () => {} }, consumeModifiers: () => {},
      tRef: { current: (key: string) => key }, updateSettings: () => {},
    } as unknown as TerminalSendsDeps);
    composer = useComposerSends({
      ...shared, agentStatus: "idle", queueOwner: owner, pendingScopeRef: { current: "scope" }, observeRef: { current: false }, stillOpenNotedRef: { current: false },
      chatNavigation: { current: 0 }, setChatLocalSend: () => {}, ended: false, heldByOpenQueue: false, answering: null, answerPending: false, pendingAnswer: null,
      settings: { autoSendQueued: true }, noteSent: () => {}, t: (key: string) => key, submitComposerMessage: terminal.submitComposerMessage,
    } as unknown as ComposerSendsDeps);
    return null;
  }
  renderToStaticMarkup(createElement(Chat));
  return { ...connection, composer, terminal, typed: () => connection.socket.sent.filter((frame) => frame.type === "submit" || frame.type === "input") };
}

/** The ways Chat has of sending while no agent works, each to be answered with the PC's refusal. */
const WAYS: [string, (page: ReturnType<typeof chat>) => unknown][] = [
  ["a message", ({ composer }) => composer.composerSend("rm -r build")],
  ["a slash command", ({ composer }) => composer.composerSend("/compact")],
  ["an image's path", ({ composer }) => composer.composerSend("look at @/tmp/shot.png")],
  ["a message to hold", ({ composer }) => composer.composerSend("later", undefined, false, false, false, true)],
  ["Send anyway", ({ composer }) => composer.composerSend("again", undefined, true)],
  ["a row of the list this device kept", ({ terminal }) => terminal.sendComposerText("old row")],
];

it.each(WAYS)("asks the PC for an agent for %s when the page sees none in the pane, and says nothing was sent", async (_what, send) => {
  using page = chat(null);
  const answer = send(page);
  const frame = await page.socket.firstFrame("submit");
  expect(frame).toMatchObject({ pane_id: PANE, agent_only: true });
  page.socket.receive({ type: "submit-result", id: frame["id"], pane_id: PANE, ok: false, code: "agent_not_ready", message: NO_AGENT_MESSAGE });
  expect(await answer).toBe("Not sent: no agent is running in this pane. Your message stayed here.");
  expect(page.typed()).toHaveLength(1);
});

it("asks for an agent when a held message is sent again from a pane its agent has left, and keeps it", async () => {
  using page = chat(null);
  const message = { id: "held-1", request_id: 1, text: "for the agent", state: "held" as const, created_at: "2026-12-22T00:00:00Z" };
  new PendingMessageStore(() => paneLifetimes.paneStorage).accept(owner, message, "earlier");
  pendingMessages.publish(owner, [], [{ id: message.id, outcome: "held", resumed: true, until: Date.now() + 60_000 }], "receipt");
  const done = page.composer.actOnPending("held-1", "steer");
  const frame = await page.socket.firstFrame("submit");
  expect(frame).toMatchObject({ resend_id: "held-1", agent_only: true });
  page.socket.receive({ type: "submit-result", id: frame["id"], pane_id: PANE, ok: false, code: "agent_not_ready", message: NO_AGENT_MESSAGE });
  await done;
  expect(pendingMessages.read(owner)).toMatchObject([{ id: "held-1", state: "held" }]);
  pendingMessages.removeCopy(owner, "held-1");
});

it.each(["cursor", "opencode", "pi"])("leaves a message to %s as its sender made it: a wrapper hides an agent from the PC's check", async (agent) => {
  using page = chat(agent);
  void page.composer.composerSend("hello");
  expect(await page.socket.firstFrame("submit")).not.toHaveProperty("agent_only");
});

describe("a PC too old to ask for an agent", () => {
  const TOO_OLD = [["submit", "pending-input"], []];
  const comments = replyCommentsKey(owner);

  it("is sent nothing, rather than typing into its shell, and Chat says to update it for a plain message", async () => {
    for (const features of TOO_OLD) {
      using page = chat(null, features);
      expect(await page.composer.composerSend("rm -r build")).toBe("Update this PC to send this message. It stayed here.");
      // a draft with a quote in it asks for an agent too, with no comment beside it
      expect(await page.composer.composerSend("> a reply\n\nwhy?", undefined, false, true)).toBe("Update this PC to send this message. It stayed here.");
      expect(page.typed()).toEqual([]);
    }
  });

  it("is named for the comments on a reply that wait beside the message", async () => {
    replyComments.add(comments, "a reply", "why?");
    try {
      for (const features of TOO_OLD) {
        using page = chat("cursor", features);
        expect(await page.composer.composerSend("> a reply\n\nwhy?", undefined, false, true)).toBe("Update this PC to send comments on a reply. Your message and comments stayed here.");
        expect(page.typed()).toEqual([]);
      }
    } finally { replyComments.clear(comments); }
  });

  it("is named with the same words in a waiting row's reason, and in the four languages", async () => {
    using page = chat(null, []);
    expect(await page.client.submit(PANE, "hello", "hello", false, "immediate", undefined, false, undefined, undefined, true))
      .toEqual({ ok: false, code: "agent_only_unsupported", message: "Update this PC to send this message. Nothing was sent." });
    const words = submitNote("agent_only_unsupported", "");
    expect([COMPOSER_KO, COMPOSER_JA, COMPOSER_ZH].map((language) => language[words])).toEqual([expect.any(String), expect.any(String), expect.any(String)]);
  });
});

it("leaves the terminal's own input line to the shell", async () => {
  using page = chat(null);
  void page.terminal.sendTerminalLine("ls");
  const frame = await page.socket.firstFrame("submit");
  expect(frame).toMatchObject({ text: "ls", typed: true });
  expect(frame).not.toHaveProperty("agent_only");
});
