import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { nativeTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";
import type { GitHubCliStatus } from "../../../../packages/protocol/pull-request.ts";
import { shownAccounts } from "../lib/githubCli.ts";
import { GitHubPage, type GitHubPageProps } from "./SettingsGitHubPage.tsx";

const urlOf = (input: RequestInfo | URL): string => input instanceof Request ? input.url : String(input);

describe("Settings → GitHub's PC rows", () => {
  let page: Page;
  let asked: { method: string; url: string; body: string | null }[];

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en"] });
    asked = [];
  });

  afterEach(async () => {
    await page.close();
    setTransport(nativeTransport);
  });

  const answer = (status: GitHubCliStatus | number) => setTransport({
    ...nativeTransport,
    fetch: async (input, init) => {
      const url = urlOf(input);
      asked.push({ method: init?.method ?? "GET", url, body: typeof init?.body === "string" ? init.body : null });
      if (url.includes("/workspace/github/sign-in")) return Response.json({ pane_id: "w9:p1", workspace_id: "w9" });
      if (url.includes("/workspace/github/status")) return typeof status === "number" ? Response.json({ error: { code: "not_found", message: "no" } }, { status }) : Response.json(status);
      return Response.json({});
    },
  });

  const settle = async (check: () => boolean): Promise<void> => {
    const deadline = Date.now() + 2_000;
    while (!check() && Date.now() < deadline) {
      await Bun.sleep(5);
      await act(async () => { await Promise.resolve(); });
    }
    if (!check()) throw new Error(`Timed out: ${document.body.textContent}`);
  };

  const render = (props: GitHubPageProps) => page.render(createElement(SettingsProvider, null, createElement(GitHubPage, props)));
  const row = () => document.querySelector("[data-section='github-accounts']");

  it("names the account gh uses on each connected PC, and opens the tab a sign-in made", async () => {
    answer({ gh: "found", accounts: [{ host: "github.com", login: "octo", active: true }, { host: "github.com", login: "octo-work", active: false }] });
    const opened: [string, string][] = [];
    await render({ machines: [{ id: "local", name: "workstation", state: "connected" }, { id: "pc2", name: "laptop", state: "disconnected" }], onOpenPane: (machine, pane) => opened.push([machine, pane]) });
    await settle(() => row()?.textContent?.includes("@octo") === true);
    expect(row()!.textContent).toContain("workstation");
    expect(row()!.textContent).not.toContain("laptop");
    expect(row()!.textContent).not.toContain("octo-work");
    const button = [...row()!.querySelectorAll("button")].find((item) => item.textContent === "Sign in again")!;
    expect(button).toBeDefined();
    await act(async () => { button.click(); });
    await settle(() => opened.length === 1);
    expect(opened).toEqual([["local", "w9:p1"]]);
    expect(asked.filter((request) => request.method === "POST").map((request) => [new URL(request.url, "http://localhost:7317").pathname, request.body])).toEqual([["/api/workspace/github/sign-in", "{}"]]);
  });

  it("offers gh's install page where gh is missing, a sign-in where gh has no account, and says so when the PC cannot tell", async () => {
    answer({ gh: "missing" });
    await render({ machines: [{ id: "local", name: "workstation", state: "connected" }], onOpenPane: () => {} });
    await settle(() => row()?.textContent?.includes("GitHub CLI (gh) is not installed.") === true);
    expect(row()!.querySelector("a")?.getAttribute("href")).toBe("https://cli.github.com");
    expect(row()!.querySelector("button")).toBeNull();

    answer({ gh: "found", accounts: [] });
    await render({ machines: [{ id: "pc3", name: "server", state: "connected" }], onOpenPane: () => {} });
    await settle(() => row()?.textContent?.includes("Not signed in to GitHub.") === true);
    expect([...row()!.querySelectorAll("button")].map((item) => item.textContent)).toEqual(["Sign in"]);

    answer(404);
    await render({ machines: [{ id: "pc4", name: "old", state: "connected" }], onOpenPane: () => {} });
    await settle(() => row()?.textContent?.includes("Couldn't read gh on this PC.") === true);
    expect(row()!.querySelector("button")).toBeNull();
  });

  it("leaves navigation alone when a sign-in answers after its row went", async () => {
    let answerSignIn: (response: Response) => void = () => {};
    setTransport({
      ...nativeTransport,
      fetch: async (input, init) => {
        const url = urlOf(input);
        asked.push({ method: init?.method ?? "GET", url, body: null });
        if (url.includes("/workspace/github/sign-in")) return await new Promise<Response>((done) => { answerSignIn = done; });
        return Response.json({ gh: "found", accounts: [] } satisfies GitHubCliStatus);
      },
    });
    const opened: string[] = [];
    await render({ machines: [{ id: "local", name: "workstation", state: "connected" }], onOpenPane: (_machine, pane) => opened.push(pane) });
    await settle(() => row()?.textContent?.includes("Not signed in to GitHub.") === true);
    await act(async () => { row()!.querySelector("button")!.click(); });
    await settle(() => asked.some((request) => request.url.includes("/workspace/github/sign-in")));
    await page.render(createElement("div"));
    await act(async () => { answerSignIn(Response.json({ pane_id: "w9:p1", workspace_id: "w9" })); await Promise.resolve(); });
    await settle(() => true);
    expect(opened).toEqual([]);
  });

  it("shows a device that can only watch no accounts and asks the PC nothing", async () => {
    answer({ gh: "found", accounts: [{ host: "github.com", login: "octo", active: true }] });
    // a row would ask in its effect, which has run once the render is in: nothing to wait for
    await render({ machines: [{ id: "local", name: "workstation", state: "connected" }], watching: true });
    expect(row()).toBeNull();
    expect(asked).toEqual([]);
  });

  it("lists every account an older gh names without saying which one it uses", () => {
    expect(shownAccounts([{ host: "github.com", login: "a", active: false }, { host: "ghe.example.com", login: "b", active: false }]).map((account) => account.login)).toEqual(["a", "b"]);
    expect(shownAccounts([{ host: "github.com", login: "a", active: false }, { host: "github.com", login: "b", active: true }]).map((account) => account.login)).toEqual(["b"]);
  });
});
