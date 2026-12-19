import { afterEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import type { Transport, WebSocketLike } from "../lib/transport.ts";
import { createWebOvisClient, fapSocketPath } from "../lib/fap/link.ts";
import { linkSupport } from "../lib/fap/support.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { FapThreadView as ThreadView, type FapThreadViewProps } from "./FapThreadView.tsx";

function FapThreadView(props: FapThreadViewProps) {
  return createElement(SettingsProvider, { children: createElement(ThreadView, props) });
}

function fakeSocket() {
  const sent: Record<string, unknown>[] = [];
  const waiters: ((frame: Record<string, unknown>) => void)[] = [];
  let closedCount = 0;
  const socket = {
    CONNECTING: 0,
    OPEN: 1,
    CLOSING: 2,
    CLOSED: 3,
    readyState: 0,
    bufferedAmount: 0,
    binaryType: "blob" as BinaryType,
    onopen: null as ((event: Event) => void) | null,
    onmessage: null as ((event: MessageEvent) => void) | null,
    onclose: null as ((event: CloseEvent) => void) | null,
    onerror: null as ((event: Event) => void) | null,
    send(data: string) {
      const frame = JSON.parse(data) as Record<string, unknown>;
      const waiter = waiters.shift();
      if (waiter) waiter(frame);
      else sent.push(frame);
    },
    close() {
      closedCount += 1;
      socket.readyState = 3;
      socket.onclose?.({ code: 1000 } as CloseEvent);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return {
    socket: socket as unknown as WebSocketLike,
    get closedCount() {
      return closedCount;
    },
    open() {
      socket.readyState = 1;
      socket.onopen?.({} as Event);
    },
    refuse() {
      socket.readyState = 3;
      socket.onerror?.({} as Event);
      socket.onclose?.({ code: 1006 } as CloseEvent);
    },
    answer(frame: object) {
      socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
    },
    next: () =>
      sent.length > 0
        ? Promise.resolve(sent.shift() as Record<string, unknown>)
        : new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve)),
  };
}

function waitForDom<T>(
  page: Page,
  check: () => T | null | undefined,
  label: string,
  timeoutMs = 5_000,
): Promise<T> {
  const initial = check();
  if (initial !== null && initial !== undefined) return Promise.resolve(initial);
  return new Promise<T>((resolve, reject) => {
    const observer = new page.window.MutationObserver(() => {
      const found = check();
      if (found !== null && found !== undefined) {
        clearTimeout(timer);
        observer.disconnect();
        resolve(found);
      }
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error(`Timed out waiting for ${label}`));
    }, timeoutMs);
    observer.observe(page.container as unknown as Parameters<typeof observer.observe>[0], {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    const after = check();
    if (after !== null && after !== undefined) {
      clearTimeout(timer);
      observer.disconnect();
      resolve(after);
    }
  });
}

const HELLO_OPERATE = {
  link: 1,
  wire: 1,
  ops: [
    "thread_send",
    "thread_interrupt",
    "thread_set_model",
    "thread_set_reasoning",
    "request_answer",
    "entity_cancel",
  ],
  access: "operate",
  preset_ceiling: "auto",
  vocabularies: [1, 2],
};

describe("FapThreadView", () => {
  let page: Page | undefined;

  afterEach(async () => {
    if (page !== undefined) {
      await page.close();
      page = undefined;
    }
  });

  function findButton(label: string): HTMLButtonElement | undefined {
    return [...page!.container.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === label || btn.getAttribute("aria-label") === label,
    );
  }

  it("offers a terminal only through the active local operating link and checks the target again on click", async () => {
    page = openPage("https://ovis.test/");
    const fake = fakeSocket();
    const support = linkSupport(() => {
      queueMicrotask(() => fake.open());
      return fake.socket;
    }, async () => 426, () => true);
    const threadId = "01929384-bcdf-7888-8444-999999999999";
    const visits: unknown[] = [];
    const reads: unknown[] = [];
    const transport = {
      kind: "native",
      async fetch(_url: string, init: RequestInit) {
        if (typeof init.body !== "string") throw new Error("Missing lookup body");
        reads.push(JSON.parse(init.body));
        return Response.json({ terminal: { paneId: "p1", terminalId: "t1", lifetime: "r1", instanceId: "worker" } });
      },
    } as unknown as Transport;
    await page.render(createElement(FapThreadView, {
      threadId, bootId: "boot", support, transport, onShowTerminal: (...args) => { visits.push(args); },
    }));
    expect(reads).toHaveLength(0);
    const hello = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: hello["id"], result: {
        ...HELLO_OPERATE, host_id: "server", ops: [...HELLO_OPERATE.ops, "thread_read"],
      } });
    });
    const button = await waitForDom(page, () => findButton("Show worker terminal"), "terminal offered");
    expect(visits).toHaveLength(0);
    await act(async () => { button.click(); });
    const query = { thread: threadId, bootId: "boot", hostId: "server" };
    expect(reads).toEqual([query, query]);
    expect(visits).toEqual([["p1", "t1", "r1"]]);
  });

  it("renders graceful fallback notice when the host does not offer the structured agent link", async () => {
    page = openPage("https://ovis.test/");
    let switched = false;
    const support = linkSupport(
      () => {
        const fake = fakeSocket();
        queueMicrotask(() => fake.refuse());
        return fake.socket;
      },
      async () => 200,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-unavail",
        bootId: "boot-old",
        harness: "claude",
        support,
        onSwitchToTerminal: () => {
          switched = true;
        },
      }),
    );

    const notice = await waitForDom(
      page,
      () => page!.container.querySelector('[data-testid="fap-unavailable"]'),
      "unavailable notice",
    );
    expect(notice.textContent).toContain("Structured agent mode not offered on this host");
    expect(notice.textContent).toContain("Existing terminal and chat views remain available");

    const openTermBtn = findButton("Open Terminal View");
    expect(openTermBtn).toBeDefined();
    await act(async () => {
      openTermBtn!.click();
    });
    expect(switched).toBe(true);
  });

  it("renders V2 timeline, usage badge, plan, subagent cancel, request card, pickers, and optimistic interrupt", async () => {
    page = openPage("https://ovis.test/");
    const fake = fakeSocket();

    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-ui",
        bootId: "boot-2",
        harness: "claude",
        model: "claude-sonnet-4-5",
        availableModels: ["claude-sonnet-4-5", "claude-opus-4-6"],
        reasoning: "medium",
        availableReasoning: ["low", "medium", "high"],
        support,
      }),
    );

    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: HELLO_OPERATE });
    });
    const subFrame = await fake.next();
    const subId = subFrame["id"] as number;
    await fake.next(); // initial credit
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
      fake.answer({ jsonrpc: "2.0", method: "event", params: { sub: subId, event: { kind: "cursor", seq: 0 } } });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: { kind: "turn_started", seq: 1, turn_id: "t1", at: "2026-12-11T00:00:00Z", model: "claude-sonnet-4-5" },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "message_chunk",
            v: 2,
            seq: 2,
            turn_id: "t1",
            at: "2026-12-11T00:00:01Z",
            message_id: "m1",
            role: "assistant",
            content: { type: "text", text: "Working on the UI..." },
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "tool_call",
            v: 2,
            seq: 3,
            turn_id: "t1",
            at: "2026-12-11T00:00:02Z",
            tool_call_id: "tc1",
            name: "read_file",
            title: "Inspecting layout",
            status: "completed",
            content: [{ type: "text", text: "ok" }],
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "plan",
            v: 2,
            seq: 4,
            turn_id: "t1",
            at: "2026-12-11T00:00:03Z",
            plan_id: "p1",
            entries: [
              { id: "e1", text: "Connect thread", status: "completed" },
              { id: "e2", text: "Render controls", status: "in_progress" },
            ],
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "subagent",
            v: 2,
            seq: 5,
            turn_id: "t1",
            at: "2026-12-11T00:00:04Z",
            thread: "sub-worker-1",
            title: "Lint helper",
            state: "running",
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "request",
            v: 2,
            seq: 6,
            turn_id: "t1",
            at: "2026-12-11T00:00:05Z",
            request_id: "req-42",
            request_kind: "approval",
            approval_kind: "command",
            title: "Run deploy script?",
            subject: { command: "./scripts/deploy.sh --prod" },
            digest: "sha256:deploy123",
            options: [
              { option_id: "allow", label: "Approve", value: "ALLOW_VALUE_NOT_ID", kind: "allow_once" },
              { option_id: "deny", label: "Decline", value: "DENY_VALUE", kind: "reject_once" },
            ],
            blocking: true,
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "usage",
            v: 2,
            seq: 7,
            turn_id: "t1",
            at: "2026-12-11T00:00:06Z",
            context_used: 50000,
            context_size: 200000,
            cost: { usd: 0.125 },
          },
        },
      });
    });

    // Verify rendered timeline items & usage badge
    expect(page.container.textContent).toContain("Working on the UI...");
    expect(page.container.textContent).toContain("read_file");
    expect(page.container.textContent).toContain("Plan (1/2)");
    expect(page.container.textContent).toContain("Lint helper");
    expect(page.container.textContent).toContain("Run deploy script?");
    expect(page.container.querySelector('[data-testid="fap-request-subject"]')?.textContent).toContain("./scripts/deploy.sh --prod");
    expect(page.container.querySelector('[data-testid="fap-request-digest"]')?.textContent).toContain("sha256:deploy123");
    expect(page.container.querySelector('[data-testid="fap-usage-badge"]')?.textContent).toContain("50.0k / 200.0k (25%)");
    expect(page.container.querySelector('[data-testid="fap-usage-badge"]')?.textContent).toContain("$0.125");

    // Test instant model picker
    const modelSelect = page.container.querySelector<HTMLSelectElement>('select[aria-label="Model"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(page!.window.HTMLSelectElement.prototype, "value")!.set!.call(modelSelect, "claude-opus-4-6");
      modelSelect.dispatchEvent(new page!.window.Event("change", { bubbles: true }) as unknown as Event);
    });
    const setModelCall = await fake.next();
    expect(setModelCall).toMatchObject({
      method: "call",
      params: { op: "thread_set_model", params: { thread: "thr-ui", model: "claude-opus-4-6" } },
    });
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: setModelCall["id"], result: { kind: "ok" } });
    });

    // Test subagent Cancel button
    const cancelBtn = findButton("Cancel");
    expect(cancelBtn).toBeDefined();
    await act(async () => {
      cancelBtn!.click();
    });
    const cancelCall = await fake.next();
    expect(cancelCall).toMatchObject({
      method: "call",
      params: { op: "entity_cancel", params: { thread: "thr-ui", entity: "subagent", entity_id: "sub-worker-1" } },
    });
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: cancelCall["id"], result: { kind: "ok" } });
    });

    // Test V2 Request Card approval button
    const approveBtn = findButton("Approve");
    expect(approveBtn).toBeDefined();
    await act(async () => {
      approveBtn!.click();
    });
    const answerCall = await fake.next();
    expect(answerCall).toEqual({
      jsonrpc: "2.0",
      id: answerCall["id"],
      method: "call",
      params: {
        op: "request_answer",
        params: {
          thread: "thr-ui",
          request_id: "req-42",
          option_id: "allow",
          digest: "sha256:deploy123",
        },
      },
    });
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: answerCall["id"], result: { kind: "ok" } });
    });
    expect(page.container.querySelector('[data-request-id="req-42"]')).toBeNull();

    // Test optimistic Stop -> "Interrupting..." before RPC reply
    const stopBtn = findButton("Stop");
    expect(stopBtn).toBeDefined();
    await act(async () => {
      stopBtn!.click();
    });
    expect(findButton("Interrupting...")).toBeDefined();
    expect(findButton("Interrupting...")?.disabled).toBe(true);
    const interruptCall = await fake.next();
    expect(interruptCall).toMatchObject({
      method: "call",
      params: { op: "thread_interrupt", params: { thread: "thr-ui" } },
    });
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: interruptCall["id"], result: { kind: "ok" } });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: { kind: "turn_ended", seq: 8, turn_id: "t1", at: "2026-12-11T00:00:07Z", status: "interrupted", response: "" },
        },
      });
    });
    expect(findButton("Interrupting...")).toBeUndefined();
  });

  it("shows read-only banner and disables composer and pickers when host grants read access", async () => {
    page = openPage("https://ovis.test/");
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-ro",
        bootId: "boot-ro",
        model: "claude-sonnet-4-5",
        availableModels: ["claude-sonnet-4-5", "claude-opus-4-6"],
        reasoning: "medium",
        availableReasoning: ["low", "medium", "high"],
        support,
      }),
    );

    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: { ...HELLO_OPERATE, access: "read" } });
    });
    const subFrame = await fake.next();
    await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subFrame["id"], result: { sub: subFrame["id"] } });
    });

    expect(page.container.querySelector('[data-testid="fap-readonly-banner"]')?.textContent).toContain(
      "Read-only session",
    );
    const textarea = page.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    expect(textarea.disabled).toBe(true);
    expect(page.container.querySelector<HTMLSelectElement>('select[aria-label="Model"]')!.disabled).toBe(true);
    expect(page.container.querySelector<HTMLSelectElement>('select[aria-label="Reasoning"]')!.disabled).toBe(true);
    expect(findButton("Send")!.disabled).toBe(true);
  });

  it("lists existing threads and creates a new thread when mounted without a threadId", async () => {
    page = openPage("https://ovis.test/");
    const sockets: ReturnType<typeof fakeSocket>[] = [];
    const selectedEvents: Array<{ threadId: string | undefined; harness?: string | undefined }> = [];
    let switched = false;

    const support = linkSupport(
      () => {
        const next = fakeSocket();
        sockets.push(next);
        queueMicrotask(() => next.open());
        return next.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        bootId: "boot-launcher",
        harness: "codex",
        cwd: "/work/project",
        support,
        onThreadChange: (threadId, harness) => {
          selectedEvents.push({ threadId, harness });
        },
        onSwitchToTerminal: () => {
          switched = true;
        },
      }),
    );

    const launcherSocket = sockets[0]!;
    const helloFrame = await launcherSocket.next();
    await act(async () => {
      launcherSocket.answer({
        jsonrpc: "2.0",
        id: helloFrame["id"],
        result: {
          ...HELLO_OPERATE,
          ops: [...HELLO_OPERATE.ops, "thread_list", "thread_create", "harnesses"],
        },
      });
    });

    const firstCall = await launcherSocket.next();
    const secondCall = await launcherSocket.next();
    const calls = [firstCall, secondCall];
    const listCall = calls.find((frame) => (frame["params"] as { op?: string } | undefined)?.op === "thread_list");
    const harnessesCall = calls.find((frame) => (frame["params"] as { op?: string } | undefined)?.op === "harnesses");
    expect(listCall).toMatchObject({
      method: "call",
      params: { op: "thread_list", params: { all_scope: true } },
    });
    expect(harnessesCall).toBeDefined();

    await act(async () => {
      launcherSocket.answer({
        jsonrpc: "2.0",
        id: listCall!["id"],
        result: {
          kind: "ok",
          threads: [
            { thread: "thr-existing", name: "Existing Thread", harness: "claude", status: "idle", cwd: "/work/old" },
          ],
        },
      });
      launcherSocket.answer({
        jsonrpc: "2.0",
        id: harnessesCall!["id"],
        result: {
          kind: "ok",
          harnesses: [{ name: "claude" }, { name: "codex" }],
        },
      });
    });

    expect(page.container.querySelector('[data-testid="fap-launcher"]')).not.toBeNull();
    expect(page.container.textContent).toContain("Existing Thread");

    const createBtn = page.container.querySelector<HTMLButtonElement>('[data-testid="fap-new-thread-btn"]')!;
    expect(createBtn.disabled).toBe(false);
    await act(async () => {
      createBtn.click();
    });

    const createCall = await launcherSocket.next();
    expect(createCall).toMatchObject({
      method: "call",
      params: {
        op: "thread_create",
        params: { harness: "codex", cwd: "/work/project", permission_preset: "read-only", requests: "wait", handover: "none", parent: "none" },
      },
    });

    await act(async () => {
      launcherSocket.answer({
        jsonrpc: "2.0",
        id: createCall["id"],
        result: { kind: "ok", thread: "thr-new-1", harness: "codex" },
      });
    });

    expect(selectedEvents).toEqual([{ threadId: "thr-new-1", harness: "codex" }]);
    expect(page.container.querySelector('[data-testid="fap-thread-view"]')).not.toBeNull();

    const closeBtn = page.container.querySelector<HTMLButtonElement>('[data-testid="fap-close-btn"]')!;
    await act(async () => {
      closeBtn.click();
    });
    expect(switched).toBe(true);
  });

  it("preserves the composer draft when send fails and clears it only after send succeeds", async () => {
    page = openPage("https://ovis.test/");
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-draft",
        bootId: "boot-draft",
        support,
      }),
    );

    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: HELLO_OPERATE });
    });
    const subFrame = await fake.next();
    await fake.next(); // credit
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subFrame["id"], result: { sub: subFrame["id"] } });
    });

    const textarea = page.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    const setTextareaValue = (value: string) => {
      Object.getOwnPropertyDescriptor(page!.window.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
      textarea.dispatchEvent(new page!.window.Event("input", { bubbles: true }) as unknown as Event);
    };

    await act(async () => {
      setTextareaValue("Keep this draft intact");
    });
    expect(textarea.value).toBe("Keep this draft intact");

    const form = page.container.querySelector<HTMLFormElement>("form.fap-composer-row")!;
    await act(async () => {
      form.dispatchEvent(new page!.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });

    // Draft is still intact while send is in flight, and stays intact when send fails.
    expect(textarea.value).toBe("Keep this draft intact");
    const firstSend = await fake.next();
    expect(firstSend).toMatchObject({
      method: "call",
      params: { op: "thread_send", params: { thread: "thr-draft", message: "Keep this draft intact" } },
    });
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: firstSend["id"],
        result: {
          kind: "error",
          error: {
            code: "device_unavailable",
            message: "Host busy",
            details: { reason: "busy" },
          },
        },
      });
    });

    expect(textarea.value).toBe("Keep this draft intact");
    expect(page.container.querySelector('[role="alert"]')?.textContent).toContain("Ovis host is busy");

    // Submit again -> draft clears only once send succeeds.
    await act(async () => {
      form.dispatchEvent(new page!.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    const secondSend = await fake.next();
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: secondSend["id"],
        result: { kind: "ok", thread: "thr-draft", turn_id: "turn-2" },
      });
    });

    expect(textarea.value).toBe("");
  });

  it("closes connecting sockets without probing when launcher or thread view unmounts mid-handshake", async () => {
    for (const threadId of [undefined, "thr-connecting"]) {
      page = openPage("https://ovis.test/");
      const fake = fakeSocket();
      let probeCalls = 0;
      const support = linkSupport(
        () => {
          queueMicrotask(() => fake.open());
          return fake.socket;
        },
        async () => {
          probeCalls += 1;
          return 200;
        },
        () => true,
      );

      await page.render(
        createElement(FapThreadView, {
          ...(threadId !== undefined ? { threadId } : {}),
          bootId: `boot-unmount-${threadId ?? "launcher"}`,
          support,
        }),
      );

      const helloFrame = await fake.next();
      expect(helloFrame["method"]).toBe("hello");
      expect(fake.closedCount).toBe(0);

      // Unmount while hello() is still unanswered.
      await page.render(null);
      expect(fake.closedCount).toBe(1);
      expect(fake.socket.readyState).toBe(3);
      expect(probeCalls).toBe(0);

      await page.close();
      page = undefined;
    }
  });

  it("renders replayed historical failures silently without alert banners or browser notifications", async () => {
    page = openPage("https://ovis.test/");
    let browserAlertCalls = 0;
    let notificationCalls = 0;
    (page.window as unknown as { alert?: () => void }).alert = () => {
      browserAlertCalls += 1;
    };
    (page.window as unknown as { Notification?: unknown }).Notification = function FakeNotification() {
      notificationCalls += 1;
    };

    const fake = fakeSocket();
    const liveEvents: unknown[] = [];
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-cold-fail",
        bootId: "boot-cold-fail",
        support,
        onLiveEvent: (event) => liveEvents.push(event),
      }),
    );

    const hello = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: hello["id"], result: HELLO_OPERATE });
    });
    const sub = await fake.next();
    await fake.next(); // credit
    const subId = sub["id"] as number;
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
    });

    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            v: 2,
            kind: "notice",
            seq: 1,
            at: "2026-12-11T00:00:01Z",
            severity: "error",
            title: "Historical crash",
            description: "Failed yesterday",
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: { v: 2, kind: "state", seq: 2, at: "2026-12-11T00:00:02Z", state: "failed" },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: { v: 2, kind: "replay_complete", seq: 3, at: "2026-12-11T00:00:03Z" },
        },
      });
    });

    const notice = await waitForDom(
      page,
      () => page!.container.querySelector(".fap-notice"),
      "historical failure notice",
    );
    expect(notice.textContent).toContain("Historical crash");
    expect(notice.getAttribute("role")).toBe("status");
    expect(page.window.document.querySelector('[role="alert"]')).toBeNull();
    expect(liveEvents).toEqual([]);
    expect(browserAlertCalls).toBe(0);
    expect(notificationCalls).toBe(0);

    // Subsequent live notice updates the timeline and notifies live listeners cleanly.
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            v: 2,
            kind: "notice",
            seq: 4,
            at: "2026-12-11T00:00:04Z",
            severity: "error",
            title: "Live error",
            description: "Happened now",
          },
        },
      });
    });

    expect(page.window.document.querySelectorAll(".fap-notice").length).toBe(2);
    expect(page.window.document.querySelector('[role="alert"]')).toBeNull();
    expect(liveEvents).toHaveLength(1);
    expect(browserAlertCalls).toBe(0);
    expect(notificationCalls).toBe(0);
  });

  it("refuses unshowable and subject-less approval requests and disables approval buttons while allowing Decline", async () => {
    page = openPage("https://ovis.test/");
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-unshowable",
        bootId: "boot-unshowable",
        support,
      }),
    );

    const hello = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: hello["id"], result: HELLO_OPERATE });
    });
    const sub = await fake.next();
    await fake.next(); // credit
    const subId = sub["id"] as number;
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "request",
            v: 2,
            seq: 1,
            turn_id: "t1",
            at: "2026-12-11T00:00:01Z",
            request_id: "req-hidden",
            request_kind: "approval",
            approval_kind: "file_change",
            title: "Apply hidden change?",
            digest: "sha256:hidden99",
            unshowable: true,
            options: [
              { option_id: "allow_once", label: "Approve", value: "allow", kind: "allow_once" },
              { option_id: "reject_once", label: "Decline", value: "deny", kind: "reject_once" },
            ],
            blocking: true,
          },
        },
      });
    });

    const warning = await waitForDom(
      page,
      () => page!.container.querySelector('[data-testid="fap-request-unshowable"]'),
      "unshowable warning",
    );
    expect(warning.textContent).toContain("Cannot approve: request details could not be shown");
    const approveBtn = findButton("Approve")!;
    const declineBtn = findButton("Decline")!;
    expect(approveBtn.disabled).toBe(true);
    expect(declineBtn.disabled).toBe(false);

    // Clicking Decline still works and sends option_id + digest.
    await act(async () => {
      declineBtn.click();
    });
    const declineCall = await fake.next();
    expect(declineCall).toEqual({
      jsonrpc: "2.0",
      id: declineCall["id"],
      method: "call",
      params: {
        op: "request_answer",
        params: {
          thread: "thr-unshowable",
          request_id: "req-hidden",
          option_id: "reject_once",
          digest: "sha256:hidden99",
        },
      },
    });
  });

  it("isolates drafts per thread on Back/Forward and preserves new text typed while send is in flight", async () => {
    page = openPage("https://ovis.test/");
    const sockets: ReturnType<typeof fakeSocket>[] = [];
    const support = linkSupport(
      () => {
        const fake = fakeSocket();
        sockets.push(fake);
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const completeConnect = async (fake: ReturnType<typeof fakeSocket>) => {
      const hello = await fake.next();
      await act(async () => {
        fake.answer({ jsonrpc: "2.0", id: hello["id"], result: HELLO_OPERATE });
      });
      const sub = await fake.next();
      await fake.next(); // credit
      await act(async () => {
        fake.answer({ jsonrpc: "2.0", id: sub["id"], result: { sub: sub["id"] } });
      });
    };

    const setTextareaValue = (textarea: HTMLTextAreaElement, value: string) => {
      Object.getOwnPropertyDescriptor(page!.window.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
      textarea.dispatchEvent(new page!.window.Event("input", { bubbles: true }) as unknown as Event);
    };

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-a",
        bootId: "boot-drafts",
        support,
      }),
    );
    await completeConnect(sockets[0]!);

    const textareaA = page.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    await act(async () => {
      setTextareaValue(textareaA, "Draft for Thread A");
    });
    expect(textareaA.value).toBe("Draft for Thread A");

    // Simulate Back/Forward navigating to Thread B -> Thread B's textarea must be empty (not Thread A's draft).
    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-b",
        bootId: "boot-drafts",
        support,
      }),
    );
    await completeConnect(sockets[1]!);

    const textareaB = page.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    expect(textareaB.value).toBe("");

    // Navigate back to Thread A -> Thread A's draft is restored.
    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-a",
        bootId: "boot-drafts",
        support,
      }),
    );
    const socketA2 = sockets[2]!;
    await completeConnect(socketA2);

    const textareaA2 = page.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    expect(textareaA2.value).toBe("Draft for Thread A");

    // Submit on Thread A, type "follow-up" while send is pending, then resolve send -> "follow-up" is preserved!
    const form = page.container.querySelector<HTMLFormElement>("form.fap-composer-row")!;
    await act(async () => {
      form.dispatchEvent(new page!.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    const sendCall = await socketA2.next();
    expect(sendCall).toMatchObject({
      method: "call",
      params: { op: "thread_send", params: { thread: "thr-a", message: "Draft for Thread A" } },
    });

    await act(async () => {
      setTextareaValue(textareaA2, "follow-up");
    });
    expect(textareaA2.value).toBe("follow-up");

    await act(async () => {
      socketA2.answer({
        jsonrpc: "2.0",
        id: sendCall["id"],
        result: { kind: "ok", thread: "thr-a", turn_id: "turn-99" },
      });
    });

    expect(textareaA2.value).toBe("follow-up");

    // Each next draft typed while a send is out survives its reply, even when it reads like the sent text.
    for (const [index, retyped] of ["follow-up", "follow-up slower"].entries()) {
      await act(async () => {
        form.dispatchEvent(new page!.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
      });
      const again = await socketA2.next();
      await act(async () => {
        setTextareaValue(textareaA2, "");
        setTextareaValue(textareaA2, retyped);
      });
      await act(async () => {
        socketA2.answer({ jsonrpc: "2.0", id: again["id"], result: { kind: "ok", thread: "thr-a", turn_id: `turn-r${index}` } });
      });
      expect(textareaA2.value).toBe(retyped);
    }

    // With no edit during the send, its reply clears the draft.
    await act(async () => {
      form.dispatchEvent(new page!.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    const last = await socketA2.next();
    await act(async () => {
      socketA2.answer({ jsonrpc: "2.0", id: last["id"], result: { kind: "ok", thread: "thr-a", turn_id: "turn-last" } });
    });
    expect(textareaA2.value).toBe("");
  });

  it("keeps the draft typed in a reopened thread when an earlier send from that thread is answered", async () => {
    page = openPage("https://ovis.test/");
    const fake = fakeSocket();
    const transport: Transport = {
      kind: "native",
      fetch: async () => new Response(null, { status: 404 }),
      openSocket() {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
      resourceUrl: (path) => path,
    };
    // the caller's client keeps its link across views, so a send outlives the view it came from
    const client = createWebOvisClient(transport);
    const frame = async (match: (sent: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> => {
      for (;;) {
        const sent = await fake.next();
        if (match(sent)) return sent;
      }
    };
    const setTextareaValue = (textarea: HTMLTextAreaElement, value: string) => {
      Object.getOwnPropertyDescriptor(page!.window.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
      textarea.dispatchEvent(new page!.window.Event("input", { bubbles: true }) as unknown as Event);
    };
    let greeted = false;
    const open = async (threadId: string): Promise<HTMLTextAreaElement> => {
      await page!.render(createElement(FapThreadView, { threadId, bootId: "boot-client", client }));
      if (!greeted) {
        greeted = true;
        const hello = await frame((sent) => sent["method"] === "hello");
        await act(async () => {
          fake.answer({ jsonrpc: "2.0", id: hello["id"], result: HELLO_OPERATE });
        });
      }
      const sub = await frame((sent) => sent["method"] === "subscribe");
      await act(async () => {
        fake.answer({ jsonrpc: "2.0", id: sub["id"], result: { sub: sub["id"] } });
      });
      return await waitForDom(
        page!,
        () => {
          const textarea = page!.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
          return textarea !== null && !textarea.disabled ? textarea : null;
        },
        `composer of ${threadId}`,
      );
    };

    try {
      const first = await open("thr-a");
      await act(async () => {
        setTextareaValue(first, "first");
      });
      await act(async () => {
        page!.container.querySelector<HTMLFormElement>("form.fap-composer-row")!
          .dispatchEvent(new page!.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
      });
      const sendCall = await frame((sent) => (sent["params"] as { op?: string } | undefined)?.op === "thread_send");

      await open("thr-b");
      const reopened = await open("thr-a");
      expect(reopened.value).toBe("first");
      await act(async () => {
        setTextareaValue(reopened, "second");
      });
      // the first send's answer arrives after the person moved on to their next message
      await act(async () => {
        fake.answer({ jsonrpc: "2.0", id: sendCall["id"], result: { kind: "ok", thread: "thr-a", turn_id: "turn-1" } });
      });
      expect(reopened.value).toBe("second");

      await open("thr-b");
      const again = await open("thr-a");
      expect(again.value).toBe("second");
    } finally {
      await page.render(null);
      await client.close();
    }
  });

  it("keeps a draft typed before the PC's boot id is known once it arrives, and starts over after a restart", async () => {
    page = openPage("https://ovis.test/");
    const sockets: ReturnType<typeof fakeSocket>[] = [];
    const support = linkSupport(
      () => {
        const fake = fakeSocket();
        sockets.push(fake);
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );
    const completeConnect = async (fake: ReturnType<typeof fakeSocket>) => {
      const hello = await fake.next();
      await act(async () => {
        fake.answer({ jsonrpc: "2.0", id: hello["id"], result: HELLO_OPERATE });
      });
      const sub = await fake.next();
      await fake.next(); // credit
      await act(async () => {
        fake.answer({ jsonrpc: "2.0", id: sub["id"], result: { sub: sub["id"] } });
      });
    };
    const composer = () => page!.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    const show = async (threadId: string, bootId: string | undefined) => {
      await page!.render(createElement(FapThreadView, { threadId, bootId, support }));
      await completeConnect(sockets.at(-1)!);
    };

    await show("thr-a", undefined);
    await act(async () => {
      Object.getOwnPropertyDescriptor(page!.window.HTMLTextAreaElement.prototype, "value")!.set!.call(composer(), "typed before health");
      composer().dispatchEvent(new page!.window.Event("input", { bubbles: true }) as unknown as Event);
    });
    const typedIn = composer();

    // the PC's health names its boot: the same PC, so the draft and its composer stay
    await show("thr-a", "boot-1");
    expect(composer()).toBe(typedIn);
    expect(composer().value).toBe("typed before health");
    await show("thr-b", "boot-1");
    expect(composer().value).toBe("");
    await show("thr-a", "boot-1");
    expect(composer().value).toBe("typed before health");

    // another boot is a restart: nothing typed for the old lifetime carries over
    await show("thr-a", "boot-2");
    expect(composer().value).toBe("");
  });

  it("names the PC in the launcher title before the roster has, and trusts no harness list across a restart", async () => {
    page = openPage("https://ovis.test/");
    const sockets: ReturnType<typeof fakeSocket>[] = [];
    const support = linkSupport(
      () => {
        const next = fakeSocket();
        sockets.push(next);
        queueMicrotask(() => next.open());
        return next.socket;
      },
      async () => 426,
      () => true,
    );
    const ops = [...HELLO_OPERATE.ops, "thread_list", "thread_create", "harnesses", "models"];
    const render = (bootId: string) => page!.render(createElement(FapThreadView, { bootId, harness: "codex", support }));

    await render("boot-1");
    expect(page.container.querySelector(".fap-thread-title")?.textContent).toBe("Agent Link on this PC");
    const launcher = sockets[0]!;
    const hello = await launcher.next();
    await act(async () => {
      launcher.answer({ jsonrpc: "2.0", id: hello["id"], result: { ...HELLO_OPERATE, ops } });
    });
    const calls = [await launcher.next(), await launcher.next()];
    const listCall = calls.find((sent) => (sent["params"] as { op?: string }).op === "thread_list")!;
    const harnessesCall = calls.find((sent) => (sent["params"] as { op?: string }).op === "harnesses")!;
    await act(async () => {
      launcher.answer({ jsonrpc: "2.0", id: listCall["id"], result: { kind: "ok", threads: [] } });
      launcher.answer({ jsonrpc: "2.0", id: harnessesCall["id"], result: { kind: "ok", harnesses: ["codex"] } });
    });
    const createBtn = await waitForDom(
      page,
      () => {
        const button = page!.container.querySelector<HTMLButtonElement>('[data-testid="fap-new-thread-btn"]');
        return button !== null && !button.disabled ? button : null;
      },
      "create enabled",
    );
    await act(async () => {
      createBtn.click();
    });
    const createCall = await launcher.next();
    await act(async () => {
      launcher.answer({ jsonrpc: "2.0", id: createCall["id"], result: { kind: "ok", thread: "thr-new", harness: "codex" } });
    });

    // the PC restarts: the launcher's list was that lifetime's, so the thread asks the new host before models
    await render("boot-2");
    const restarted = sockets.at(-1)!;
    const restartedHello = await restarted.next();
    expect(restartedHello["method"]).toBe("hello");
    await act(async () => {
      restarted.answer({ jsonrpc: "2.0", id: restartedHello["id"], result: { ...HELLO_OPERATE, ops } });
    });
    const afterHello = [await restarted.next(), await restarted.next(), await restarted.next()];
    const ops2 = afterHello.filter((sent) => sent["method"] === "call").map((sent) => (sent["params"] as { op?: string }).op);
    expect(ops2).toEqual(["harnesses"]);
  });

  it("does not send on Enter during IME composition (isComposing, keyCode 229, or compositionstart) and sends on normal Enter", async () => {
    page = openPage("https://ovis.test/");
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-ime",
        bootId: "boot-ime",
        support,
      }),
    );

    const hello = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: hello["id"], result: HELLO_OPERATE });
    });
    const sub = await fake.next();
    await fake.next(); // credit
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: sub["id"], result: { sub: sub["id"] } });
    });

    const textarea = page.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(page!.window.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "hello composed");
      textarea.dispatchEvent(new page!.window.Event("input", { bubbles: true }) as unknown as Event);
    });

    // 1. Enter with isComposing: true must NOT send.
    await act(async () => {
      const event = new page!.window.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      textarea.dispatchEvent(event as unknown as Event);
    });

    // 2. Enter with keyCode: 229 (WebKit post-compositionend) must NOT send.
    await act(async () => {
      const event = new page!.window.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        isComposing: false,
      });
      Object.defineProperty(event, "keyCode", { value: 229 });
      textarea.dispatchEvent(event as unknown as Event);
    });

    // 3. Enter between compositionstart and compositionend must NOT send.
    await act(async () => {
      textarea.dispatchEvent(new page!.window.Event("compositionstart", { bubbles: true }) as unknown as Event);
      const event = new page!.window.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        isComposing: false,
      });
      textarea.dispatchEvent(event as unknown as Event);
      textarea.dispatchEvent(new page!.window.Event("compositionend", { bubbles: true }) as unknown as Event);
    });

    // Draft is still untouched and Send button is still enabled (not sending).
    expect(textarea.value).toBe("hello composed");
    expect(findButton("Send")?.disabled).toBe(false);

    // 4. Normal non-composing Enter sends immediately.
    await act(async () => {
      const event = new page!.window.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        isComposing: false,
      });
      textarea.dispatchEvent(event as unknown as Event);
    });

    const sendCall = await fake.next();
    expect(sendCall).toMatchObject({
      method: "call",
      params: { op: "thread_send", params: { thread: "thr-ime", message: "hello composed" } },
    });
  });

  it("reuses shared transportLinkSupport across unmount and remount with 0 additional probes", async () => {
    page = openPage("https://ovis.test/");
    let probeCalls = 0;
    let socketOpens = 0;
    const probePath = fapSocketPath();
    const transport: Transport = {
      kind: "native",
      async fetch(input) {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === probePath) {
          probeCalls += 1;
          return new Response("<html></html>", { status: 200 });
        }
        return new Response(null, { status: 404 });
      },
      openSocket() {
        socketOpens += 1;
        const fake = fakeSocket();
        queueMicrotask(() => fake.refuse());
        return fake.socket;
      },
      openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
      resourceUrl: (path) => path,
    };

    await page.render(
      createElement(FapThreadView, {
        bootId: "boot-cache-view",
        transport,
      }),
    );
    await waitForDom(
      page,
      () => page!.container.querySelector('[data-testid="fap-unavailable"]'),
      "first mount unavailable",
    );
    expect(probeCalls).toBe(1);
    expect(socketOpens).toBe(1);

    // Unmount and remount with the same transport & bootId -> 0 additional probes.
    await page.render(null);
    await page.render(
      createElement(FapThreadView, {
        bootId: "boot-cache-view",
        transport,
      }),
    );
    await waitForDom(
      page,
      () => page!.container.querySelector('[data-testid="fap-unavailable"]'),
      "remount unavailable from cache",
    );
    expect(probeCalls).toBe(1);
    expect(socketOpens).toBe(1);
  });

  it("pins an available surface, defaults to read only and requires explicit consent for a native terminal", async () => {
    page = openPage("https://ovis.test/");
    const fake = fakeSocket();
    const support = linkSupport(() => {
      queueMicrotask(() => fake.open());
      return fake.socket;
    }, async () => 426, () => true);
    await page.render(createElement(FapThreadView, { bootId: "boot-surface", support }));
    const hello = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: hello["id"], result: {
        ...HELLO_OPERATE, preset_ceiling: "full-access", ops: [...HELLO_OPERATE.ops, "thread_list", "thread_create", "harnesses"],
      } });
    });
    const list = await fake.next();
    const describe = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: list["id"], result: { kind: "ok", threads: [] } });
      fake.answer({ jsonrpc: "2.0", id: describe["id"], result: { kind: "ok", harnesses: [
        { id: "codex", available: false, reason: "binary_missing" },
        { id: "agy", available: true, surfaces: [
          { id: "terminal-interactive", label: "Interactive terminal", available: true, capabilities: { presets: ["full-access"], interactive_terminal: true } },
          { id: "default", label: "Print", available: true, capabilities: { presets: ["full-access", "auto", "read-only"] } },
        ] },
      ] } });
    });
    const select = (key: string) => page!.container.querySelector<HTMLSelectElement>(`[data-testid="fap-${key}-select"]`)!;
    const choose = async (key: string, value: string) => act(async () => {
      const el = select(key);
      el.value = value;
      el.dispatchEvent(new page!.window.Event("change", { bubbles: true }) as unknown as Event);
    });
    const create = page.container.querySelector<HTMLButtonElement>('[data-testid="fap-new-thread-btn"]')!;
    expect([...select("harness").options].map(option => option.value)).toEqual(["agy"]);
    expect(page.container.textContent).toContain("binary missing");
    expect(select("surface").value).toBe("default");
    expect(select("preset").value).toBe("read-only");
    expect(create.disabled).toBe(false);
    await choose("surface", "terminal-interactive");
    expect(select("preset").value).toBe("");
    expect(create.disabled).toBe(true);
    await choose("preset", "full-access");
    expect(create.disabled).toBe(true);
    const confirm = () => page!.container.querySelector<HTMLInputElement>('[data-testid="fap-confirm-full-access"]')!;
    await act(async () => { confirm().click(); });
    expect(create.disabled).toBe(false);
    await choose("surface", "default");
    await choose("preset", "full-access");
    expect(confirm().checked).toBe(false);
    expect(create.disabled).toBe(true);
    await choose("surface", "terminal-interactive");
    await choose("preset", "full-access");
    await act(async () => { confirm().click(); });
    await act(async () => { create.click(); });
    const request = await fake.next();
    expect(request["params"]).toEqual({ op: "thread_create", params: {
      harness: "agy", surface: "terminal-interactive", permission_preset: "full-access", requests: "wait", handover: "none", parent: "none",
    } });
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: request["id"], result: { kind: "error", error: { code: "unsupported", message: "Permission changed" } } });
    });
    expect(confirm().checked).toBe(false);
    expect(create.disabled).toBe(true);
  });

  it("never adds an unoffered URL fap_harness to launcher choices", async () => {
    page = openPage("https://ovis.test/");
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        bootId: "boot-launcher-harness",
        harness: "bogus-url-harness",
        support,
      }),
    );

    const hello = await fake.next();
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: hello["id"],
        result: { ...HELLO_OPERATE, ops: [...HELLO_OPERATE.ops, "thread_list", "thread_create", "harnesses"] },
      });
    });
    const callA = await fake.next();
    const callB = await fake.next();
    const listCall = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "thread_list")!;
    const harnessesCall = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "harnesses")!;
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: listCall["id"], result: { kind: "ok", threads: [] } });
      fake.answer({ jsonrpc: "2.0", id: harnessesCall["id"], result: { kind: "ok", harnesses: ["claude", "codex"] } });
    });

    const select = page.container.querySelector<HTMLSelectElement>('[data-testid="fap-harness-select"]')!;
    const optionValues = [...select.options].map((opt) => opt.value);
    expect(optionValues).toEqual(["claude", "codex"]);
    expect(select.value).toBe("claude");
  });
});
