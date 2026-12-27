import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from "bun:test";
import { act, useState, type ReactNode } from "react";

import type { RemoteAccess } from "../../../../packages/protocol/protocol.ts";
import * as join from "../lib/account/join.ts";
import * as api from "../lib/api.ts";
import { host } from "../../../../next/bridge/lib/host.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { INSTALL_GIVE_UP_MS } from "../lib/setupGuideFlow.ts";
import type { RelayState } from "../lib/useRelay.ts";
import { useMachinePullRequests } from "../lib/useSidebarPullRequests.ts";
import { AgentTile } from "./AgentTile.tsx";
import { BackgroundTasks } from "./BackgroundTasks.tsx";
import { AccountQr } from "./ConnectPhoneAccountQr.tsx";
import { ConnectPhoneDialog } from "./ConnectPhoneDialog.tsx";
import { ListReason } from "./ListReason.tsx";
import { RuntimeFacts } from "./SettingsAboutPage.tsx";

let page: Page;
/** every read asked so far, in order: a test answers each when it likes */
let asked: PromiseWithResolvers<unknown>[];

beforeEach(() => {
  page = openPage();
  asked = [];
  jest.useFakeTimers();
});
afterEach(async () => {
  jest.useRealTimers();
  try { await page.close(); } finally { mock.restore(); }
});

const ask = (): Promise<never> => {
  const read = Promise.withResolvers<unknown>();
  asked.push(read);
  return read.promise as Promise<never>;
};
const show = (node: ReactNode) => page.render(<SettingsProvider>{node}</SettingsProvider>);
const answer = (index: number, value: unknown) => act(async () => { asked[index]!.resolve(value); });
const pass = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
const turn = (state: "hidden" | "visible") => act(async () => {
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: state });
  Object.defineProperty(page.window.document, "hidden", { configurable: true, value: state === "hidden" });
  page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
});

function PullRequests({ signature = "a" }: { signature?: string }) {
  return <output>{useMachinePullRequests("local", true, signature)?.repos_checked}</output>;
}

interface Reader {
  readonly name: string;
  readonly every: number;
  readonly node: ReactNode;
  readonly spy: () => void;
  readonly said: (word: string) => unknown;
}

const READERS: readonly Reader[] = [
  { name: "ListReason", every: 15_000, node: <ListReason />, spy: () => { spyOn(api, "fetchListReason").mockImplementation(ask); }, said: (word) => word },
  { name: "the sidebar's pull requests", every: 60_000, node: <PullRequests />, spy: () => { spyOn(host.files, "fetchPullRequestsOverview").mockImplementation(ask); }, said: (word) => ({ items: [], repos_checked: word, cli_warning: null }) },
];

for (const { name, every, node, spy, said } of READERS) describe(name, () => {
  beforeEach(async () => { spy(); await show(node); });

  it("asks at once and then on each turn, also while an earlier read is still out", async () => {
    expect(asked).toHaveLength(1);
    await pass(every - 1);
    expect(asked).toHaveLength(1);
    await pass(1);
    expect(asked).toHaveLength(2);
    await answer(1, said("second"));
    expect(page.container.textContent).toContain("second");
  });

  it("drops an answer that comes after a newer one", async () => {
    await pass(every);
    await answer(1, said("newer"));
    await answer(0, said("older"));
    expect(page.container.textContent).toContain("newer");
    expect(page.container.textContent).not.toContain("older");
  });

  it("keeps what it read last when a read fails, and asks again", async () => {
    await answer(0, said("first"));
    await pass(every);
    await act(async () => { asked[1]!.reject(new Error("down")); });
    expect(page.container.textContent).toContain("first");
    await pass(every);
    expect(asked).toHaveLength(3);
  });

  it("asks nothing while the page is hidden, and once as it shows again", async () => {
    await answer(0, said("first"));
    await turn("hidden");
    await pass(every * 3);
    expect(asked).toHaveLength(1);
    await turn("visible");
    expect(asked).toHaveLength(2);
    await pass(every);
    expect(asked).toHaveLength(3);
  });

  it("asks no more once it is gone, and takes no late answer", async () => {
    using errors = spyOn(console, "error");
    await show(null);
    await answer(0, said("late"));
    await pass(every * 2);
    expect(asked).toHaveLength(1);
    expect(page.container.textContent).toBe("");
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("the sidebar's pull requests, when the workspaces change", () => {
  beforeEach(() => { READERS[1]!.spy(); });

  it("asks at once, keeps the list it has and drops the answer to the older question", async () => {
    await show(<PullRequests />);
    await answer(0, READERS[1]!.said("first"));
    await pass(60_000);
    await show(<PullRequests signature="b" />);
    expect(asked).toHaveLength(3);
    await answer(1, READERS[1]!.said("older"));
    expect(page.container.textContent).toBe("first");
    await answer(2, READERS[1]!.said("newer"));
    expect(page.container.textContent).toBe("newer");
  });

  it("ends a read that nobody waits for any more", async () => {
    await show(<PullRequests />);
    const signal = (host.files.fetchPullRequestsOverview as unknown as ReturnType<typeof mock>).mock.calls[0]!.find((arg) => arg instanceof AbortSignal) as AbortSignal;
    expect(signal.aborted).toBe(false);
    await show(null);
    expect(signal.aborted).toBe(true);
  });
});

describe("the terminal runtime in Settings", () => {
  const EVERY = 10_000;
  const health = (runtime: "herdr" | "herdr-core") => ({ herdr_runtime: { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: null, locked: null, default_runtime: runtime } });
  const shown = () => page.container.querySelector("[data-default-runtime]")?.getAttribute("data-default-runtime");

  beforeEach(async () => {
    spyOn(api, "fetchBridgeHealth").mockImplementation(ask);
    spyOn(api, "fetchMovePlan").mockReturnValue(new Promise(() => {}));
    await show(<RuntimeFacts version="0.9.5" runtime="herdr" core={null} facts={null} bootId="boot-1" onOpenPane={() => {}} />);
  });

  it("is read at once, on each turn and at once after a restart", async () => {
    expect(asked).toHaveLength(1);
    await pass(EVERY);
    expect(asked).toHaveLength(2);
    await show(<RuntimeFacts version="0.9.5" runtime="herdr" core={null} facts={null} bootId="boot-2" onOpenPane={() => {}} />);
    expect(asked).toHaveLength(3);
  });

  it("is not read while the page is hidden, and once as it shows again", async () => {
    await turn("hidden");
    await pass(EVERY * 3);
    expect(asked).toHaveLength(1);
    await turn("visible");
    expect(asked).toHaveLength(2);
  });

  it("is not set back by an answer that comes after a newer one", async () => {
    await pass(EVERY);
    await answer(1, health("herdr-core"));
    expect(shown()).toBe("herdr-core");
    await answer(0, health("herdr"));
    expect(shown()).toBe("herdr-core");
  });
});

describe("the open list of plan and background tasks", () => {
  const EVERY = 3_000;
  let tasks: PromiseWithResolvers<unknown>[];
  const noTasks = { tasks: [], runs: [], moreRunning: 0, serverTime: null };
  const step = (label: string) => ({ steps: [{ id: "1", label, active: null, status: "pending", blocked_by: [] }], serverTime: null });
  const list = (paneId: string) => <BackgroundTasks paneId={paneId} count={1} omo={false} agentStatus="working" plan={{ done: 0, total: 1, current: null }} />;
  const menu = () => document.querySelector(".bg-tasks-menu")?.textContent ?? "";
  const tell = (index: number, value: unknown) => act(async () => { tasks[index]!.resolve(value); });

  beforeEach(async () => {
    page.setGlobals({
      MutationObserver: page.window.MutationObserver,
      ResizeObserver: page.window.ResizeObserver,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: globalThis.matchMedia });
    tasks = [];
    spyOn(api, "fetchPanePlan").mockImplementation(ask);
    spyOn(api, "fetchPaneOmoActivity").mockImplementation(() => {
      const read = Promise.withResolvers<unknown>();
      tasks.push(read);
      return read.promise as Promise<never>;
    });
    await show(list("p1"));
    await act(async () => { page.one<HTMLButtonElement>(".bg-tasks-toggle").click(); });
    for (let i = 0; i < 6 && menu() === ""; i += 1) await act(async () => { await Promise.resolve(); });
  });

  it("is read as it opens, and again a pause after each answer", async () => {
    expect([asked.length, tasks.length]).toEqual([1, 1]);
    expect(menu()).toContain("Reading the plan…");
    expect(menu()).toContain("Loading…");
    await pass(EVERY * 3);
    expect([asked.length, tasks.length]).toEqual([1, 1]);
    await answer(0, step("write it"));
    await tell(0, noTasks);
    expect(menu()).toContain("write it");
    expect(menu()).toContain("No background tasks to show yet");
    await pass(EVERY);
    expect([asked.length, tasks.length]).toEqual([2, 2]);
  });

  it("keeps the tasks and says so when a read fails, and asks again", async () => {
    await tell(0, noTasks);
    await pass(EVERY);
    await act(async () => { tasks[1]!.reject(new Error("down")); asked[0]!.reject(new Error("down")); });
    expect(menu()).toContain("Couldn't refresh: this is the list as it last read");
    expect(menu()).toContain("Couldn't read the plan. Trying again…");
    await pass(EVERY);
    expect([asked.length, tasks.length]).toEqual([2, 3]);
    await answer(1, step("write it"));
    await tell(2, noTasks);
    expect(menu()).not.toContain("Couldn't");
  });

  it("is not read while the page is hidden, and once as it shows again, with what it showed still there", async () => {
    await answer(0, step("write it"));
    await tell(0, noTasks);
    await turn("hidden");
    await pass(EVERY * 3);
    expect([asked.length, tasks.length]).toEqual([1, 1]);
    await turn("visible");
    expect([asked.length, tasks.length]).toEqual([2, 2]);
    expect(menu()).toContain("write it");
  });

  it("takes no answer about the pane it was on before", async () => {
    await show(list("p2"));
    expect([asked.length, tasks.length]).toEqual([2, 2]);
    await answer(0, step("the old pane's"));
    expect(menu()).toContain("Reading the plan…");
    await answer(1, step("the new pane's"));
    expect(menu()).toContain("the new pane's");
  });
});

const RELAY: RelayState = {
  status: { phase: "online", relay: "wss://relay.ovis.example", app: "https://app.ovis.example", sessions: 0, blocked: null, error: null },
  unsupported: false, readFailed: false, pending: false, request: () => new Promise(() => {}), reread: () => {},
};

describe("an agent's install, looked for until the PC lists the agent", () => {
  const EVERY = 3_000;
  const row = (installed: boolean) => ({
    id: "codex", name: "Codex", kind: "harness", install: {}, no_install: null, sign_in: null,
    state: { installed, version: installed ? "1.2.3" : null, on_path: installed, runs: installed },
  }) as never;
  const catalog = (installed: boolean) => ({ agents: [row(installed)] });
  const tile = () => page.container.querySelector("[data-agent]")?.getAttribute("data-state");
  let installed: string[];
  let errors: (string | null)[];

  beforeEach(async () => {
    installed = [];
    errors = [];
    spyOn(api, "fetchAgentCatalog").mockImplementation(ask);
    spyOn(api, "startAgentInstall").mockResolvedValue({ pane_id: "w1:p1" } as never);
    await show(<AgentTile agent={row(false)} has={false} machineId="local" onOpenTerminal={() => {}} onInstalled={(id) => { installed.push(id); }} onError={(_id, message) => { errors.push(message); }} />);
    await act(async () => { page.one<HTMLButtonElement>(".setup-tile-install").click(); });
    expect(tile()).toBe("installing");
    errors = [];
  });

  it("is not looked for while the page is hidden, and at once as it shows again", async () => {
    expect(asked).toHaveLength(1);
    await answer(0, catalog(false));
    await turn("hidden");
    await pass(EVERY * 3);
    expect(asked).toHaveLength(1);
    await turn("visible");
    expect(asked).toHaveLength(2);
    await answer(1, catalog(true));
    expect(installed).toContain("codex");
  });

  it("is not given up for the time the page was hidden: the PC is asked first", async () => {
    await turn("hidden");
    await pass(INSTALL_GIVE_UP_MS * 2);
    expect(tile()).toBe("installing");
    await turn("visible");
    await pass(EVERY - 1);
    expect(tile()).toBe("installing");
    await answer(asked.length - 1, catalog(true));
    expect(installed).toContain("codex");
    expect(errors).toEqual([]);
  });

  it("is given up ten minutes after its press, and soon after the page shows again when they passed hidden", async () => {
    await pass(INSTALL_GIVE_UP_MS - 1);
    expect(tile()).toBe("installing");
    await turn("hidden");
    await turn("visible");
    await pass(30_000);
    expect(tile()).toBe("stuck");
    await turn("hidden");
    await turn("visible");
    expect(tile()).toBe("stuck");
  });

  it("is given up on short visits too, as soon as the PC answers after the ten minutes that it is not there", async () => {
    await turn("hidden");
    await pass(INSTALL_GIVE_UP_MS);
    await turn("visible");
    await pass(EVERY - 1);
    expect(tile()).toBe("installing");
    await turn("hidden");
    await pass(EVERY);
    await turn("visible");
    await answer(asked.length - 1, catalog(false));
    expect(tile()).toBe("stuck");
    await turn("hidden");
    await turn("visible");
    expect(tile()).toBe("stuck");
    await answer(asked.length - 1, catalog(true));
    expect(installed).toContain("codex");
  });
});

describe("this PC's Tailscale, while a step of it is on screen", () => {
  const EVERY = 3_000;
  const access = (state: "missing" | "stopped" | "running"): RemoteAccess => ({
    platform: "darwin", tailscale: { state, serving_url: null, serve_command: state === "running" ? "tailscale serve --bg 7317" : null, serve_url: state === "running" ? "https://desk.example.ts.net" : null },
  }) as RemoteAccess;
  const step = () => document.querySelector("[data-tailscale]")?.getAttribute("data-tailscale");
  const front = () => act(async () => { page.window.dispatchEvent(new page.window.Event("focus")); });

  beforeEach(async () => {
    page.setGlobals({ Event: page.window.Event, CustomEvent: page.window.CustomEvent });
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(() => new Promise<Response>(() => {}), { preconnect: globalThis.fetch.preconnect }));
    spyOn(api, "fetchRemoteAccess").mockImplementation(ask);
    await show(<ConnectPhoneDialog plan={{ kind: "stopped" }} tailscale={{ kind: "stopped" }} platform="darwin" pairUrl={null} relay={RELAY} readOnly={false} closesGate={false} canPair
      signedIn={false} joinBySignIn={false} account={null} machines={[]} onConnectMachine={() => {}} onClose={() => {}} />);
    expect(step()).toBe("stopped");
  });

  it("is read on each turn and as the window comes to the front", async () => {
    await pass(EVERY);
    const before = asked.length;
    expect(before).toBeGreaterThan(0);
    await pass(EVERY);
    expect(asked).toHaveLength(before + 1);
    await front();
    expect(asked).toHaveLength(before + 2);
    await answer(before + 1, access("running"));
    expect(step()).toBe("command");
  });

  it("is not set back by an answer that comes after a newer one", async () => {
    await pass(EVERY * 2);
    await answer(asked.length - 1, access("running"));
    expect(step()).toBe("command");
    await answer(asked.length - 2, access("stopped"));
    expect(step()).toBe("command");
  });

  it("is not read while the page is hidden, and at once as it shows again", async () => {
    await pass(EVERY);
    const before = asked.length;
    await turn("hidden");
    await pass(EVERY * 3);
    expect(asked).toHaveLength(before);
    expect(step()).toBe("stopped");
    await turn("visible");
    expect(asked).toHaveLength(before + 1);
    await answer(before, access("running"));
    expect(step()).toBe("command");
  });
});

describe("a PC another device is still setting up in the account", () => {
  const EVERY = 3_000;
  const status = (account: string | null, enrolling: boolean) => ({ account, enrolling, unlinked: [], removals: [], adds: [], blocked: [] });
  let accounts: (string | null)[];
  const unfinished = () => (page.container.textContent ?? "").includes("Not finished yet");

  function Tab() {
    const [account, setAccount] = useState<string | null | undefined>(undefined);
    if (account !== undefined && accounts.at(-1) !== account) accounts.push(account);
    return <AccountQr relay={RELAY} phone={false} active signedIn accountId="acct_1" pcAccount={account ?? null} onPcAccount={setAccount} relayControls={null} />;
  }

  beforeEach(async () => {
    accounts = [];
    page.setGlobals({ Event: page.window.Event, CustomEvent: page.window.CustomEvent });
    spyOn(join, "pcAccountStatus").mockImplementation(ask);
    await show(<Tab />);
    await answer(0, status("acct_1", true));
    expect(unfinished()).toBe(true);
  });

  it("is not taken out of the account by an answer that comes after a newer one", async () => {
    await pass(EVERY * 2);
    await answer(asked.length - 1, status("acct_1", true));
    await answer(asked.length - 2, status(null, false));
    expect(accounts).toEqual(["acct_1"]);
    expect(unfinished()).toBe(true);
  });

  it("is not read while the page is hidden, and at once as it shows again", async () => {
    await pass(EVERY);
    const before = asked.length;
    await turn("hidden");
    await pass(EVERY * 3);
    expect(asked).toHaveLength(before);
    expect(unfinished()).toBe(true);
    await turn("visible");
    expect(asked).toHaveLength(before + 1);
    await answer(before, status("acct_1", false));
    expect(unfinished()).toBe(false);
    expect(accounts).toEqual(["acct_1"]);
    await pass(EVERY * 2);
    expect(asked).toHaveLength(before + 1);
  });
});
