import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { FileNameLookupContext } from "../lib/fileNameLookup.ts";
import { OpenFileContext } from "../lib/filePaths.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { ChatPaneContext } from "./ChatWork.tsx";
import { CodexHistoryDialog } from "./CodexHistoryDialog.tsx";
import { ChatView } from "./ChatView.tsx";
import { MarkdownImageContext } from "./Markdown.tsx";

const id = "01a278a3-ea65-7be3-8747-2b156c372a33";
const view = (text: string, history = "history", thread = id) => Response.json({
  thread_id: thread,
  conversation: { source: "codex-transcript", history_id: history, cursor: text === "Latest" ? "older" : null,
    turns: [{ role: "assistant", ts: null, parts: [{ kind: "text", text }, { kind: "image", ref: "private" },
      { kind: "tool", name: "Run", summary: "Run tests", input: "test", output: "passed", output_ref: "private" }] }] },
});
let page: Page;
const browser = ["ResizeObserver", "MutationObserver", "HTMLDivElement"] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();
const address = (input: RequestInfo | URL) => typeof input === "string" ? input : "url" in input ? input.url : input.href;
const screen = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const field = () => screen().querySelector<HTMLInputElement>("input")!;
const button = (label: string) => [...document.querySelectorAll("button")].find(item => item.textContent === label);
const click = (label: string) => act(async () => { button(label)!.click(); });
const render = () => page.render(<SettingsProvider><MachineContext.Provider value="remote">
  <CodexHistoryDialog paneId="t1" onClose={() => {}} />
</MachineContext.Provider></SettingsProvider>);

beforeEach(() => {
  page = openPage();
  for (const key of browser) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
  }
});
afterEach(async () => {
  await page.close();
  mock.restore();
  for (const [key, previous] of saved) {
    if (previous) Object.defineProperty(globalThis, key, previous);
    else Reflect.deleteProperty(globalThis, key);
  }
});

it("only reads the exact requested Codex history and keeps older pages off the live pane's tool and image routes", async () => {
  const requests: string[] = [];
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(address(input), "http://localhost");
    requests.push([init?.method, url.pathname, url.searchParams.get("pane_id"), url.searchParams.get("view_thread"), url.searchParams.get("before")].join(" "));
    return view(url.searchParams.has("before") ? "First" : requests.length === 1 ? "Latest" : "Refreshed");
  }, { preconnect: globalThis.fetch.preconnect }));
  await render();
  await page.type(field(), "x");
  await click("View messages");
  expect(screen().querySelector('[role="alert"]')?.textContent).toContain("full session ID");
  expect(requests).toEqual([]);
  await page.type(field(), "  " + id.toUpperCase() + " ");
  await click("View messages");
  expect(screen().textContent).toContain("Latest");
  expect(screen().querySelector("img")).toBeNull();
  await click("Earlier messages");
  expect([...screen().querySelectorAll("li")].map(li => li.querySelector("p")?.textContent)).toEqual(["First", "Latest"]);
  await click("Refresh");
  expect(screen().textContent).toContain("Refreshed");
  expect(screen().textContent).not.toContain("First");
  const url = `GET /api/machines/remote/sessions/history t1 ${id} `;
  expect(requests).toEqual([url, url + "older", url]);
});

it("refuses mixed pages or an answer naming a different session", async () => {
  const replies = [view("Latest"), view("Wrong page", "different"), view("Wrong ID", "history", "wrong")];
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => replies.shift()!, { preconnect: globalThis.fetch.preconnect }));
  await render();
  await page.type(field(), id);
  await click("View messages");
  await click("Earlier messages");
  expect(screen().textContent).not.toContain("Wrong page");
  expect(screen().querySelector('[role="alert"]')?.textContent).toContain("history changed");
  await click("Refresh");
  expect(screen().textContent).not.toContain("Wrong ID");
  await page.type(field(), "other");
  expect(screen().textContent).not.toContain("Latest");
});

it("keeps lookup out of watching mode and cancels the request on a pane switch", async () => {
  let aborted = false;
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (address(input).includes("view_thread")) return new Promise<Response>(resolve => {
      init?.signal?.addEventListener("abort", () => { aborted = true; resolve(view("Late")); });
    });
    if (address(input).includes("pane/read?")) return Response.json({ read: { text: "› Ask Codex to do anything" } });
    return Response.json(address(input).includes("pane/conversation?") ? { source: "scrollback", turns: [], unavailable: "not_found" } : { commands: [], prompt: null });
  }, { preconnect: globalThis.fetch.preconnect }));
  const chat = (paneId: string, watching: boolean) => page.render(<SettingsProvider>
    <ChatView paneId={paneId} refreshKey={0} connected ended={false} agent="codex" interactive watching={watching} />
  </SettingsProvider>);
  await chat("t1", true);
  expect(button("View Codex history by ID")).toBeUndefined();
  await chat("t1", false);
  const reason = document.querySelector(".chat-unavailable-reason")?.textContent;
  expect(reason).toContain("Check Terminal before sending");
  expect(reason).not.toContain("/statusline");
  await click("View Codex history by ID");
  await page.type(field(), id);
  await click("View messages");
  await chat("t2", false);
  expect(aborted).toBe(true);
  expect(screen()).toBeNull();
  expect(document.body.textContent).not.toContain("Late");
});

it("renders read-only Codex history with standard Chat UI turns, Markdown and work blocks without hitting live-pane routes", async () => {
  const requests: string[] = [];
  const fileChecks: string[] = [];
  const openedFiles: string[] = [];
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    const url = new URL(address(input), "http://localhost");
    requests.push(url.pathname);
    return Response.json({
      thread_id: id,
      conversation: {
        source: "codex-transcript",
        history_id: "h-rich",
        cursor: null,
        turns: [
          {
            role: "user",
            ts: "2026-12-15T10:00:00Z",
            parts: [{ kind: "text", text: "Check @/repo/.ovis/shot-20261215-100000-abcdef12.png and **fix** it" }],
          },
          {
            role: "assistant",
            ts: "2026-12-15T10:00:01Z",
            end_ts: "2026-12-15T10:00:05Z",
            parts: [
              { kind: "text", text: "Checking the diff.", phase: "commentary" },
              {
                kind: "tool",
                name: "exec",
                summary: "git status",
                input: 'text(await tools.exec_command({cmd:"git status"}))',
                output: "clean",
                output_ref: "live-ref",
                images: [{ media_type: "image/png", ref: "codex-tool:1:0" }],
              },
              { kind: "text", text: "Done with **Markdown** and `code`.", phase: "final_answer" },
            ],
          },
        ],
      },
    });
  }, { preconnect: globalThis.fetch.preconnect }));

  await page.render(
    <SettingsProvider>
      <MachineContext.Provider value="local">
        <MarkdownImageContext.Provider value={() => ({ kind: "failed", reason: "must not resolve" }) as never}>
          <FileNameLookupContext.Provider value={{ known: () => undefined, ask: async (name) => { fileChecks.push(name); return true; } }}>
            <OpenFileContext.Provider value={(path) => openedFiles.push(path)}>
              <ChatPaneContext.Provider value="live-pane">
                <CodexHistoryDialog paneId="live-pane" onClose={() => {}} />
              </ChatPaneContext.Provider>
            </OpenFileContext.Provider>
          </FileNameLookupContext.Provider>
        </MarkdownImageContext.Provider>
      </MachineContext.Provider>
    </SettingsProvider>,
  );

  await page.type(field(), id);
  await click("View messages");

  const dialog = screen();
  expect(dialog.querySelector('.chat-transcript[data-conversation-source="codex-transcript"]')).not.toBeNull();
  expect(dialog.querySelector(".chat-turn-user .chat-bubble")).not.toBeNull();
  expect(dialog.querySelector(".chat-turn-agent .chat-agent-head .agent-mark")).not.toBeNull();
  expect(dialog.querySelector(".chat-turn-agent .markdown strong")?.textContent).toBe("Markdown");
  expect(dialog.querySelector(".chat-turn-agent .markdown code")?.textContent).toBe("code");
  expect(dialog.querySelector(".chat-turn-agent .work-block")).not.toBeNull();
  expect(dialog.querySelector("img")).toBeNull();
  expect(requests).toEqual(["/api/sessions/history"]);
  expect(fileChecks).toEqual([]);
  expect(openedFiles).toEqual([]);
});
