import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import { PullRequestPanel } from "./PullRequestPanel.tsx";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import type { PullRequestCheckLog, PullRequestView } from "../../../../packages/protocol/pull-request.ts";
import { composerDraftKey, composerDrafts } from "../lib/composerDraft.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { paneLifetimes } from "../lib/paneLifetime.ts";
import { SettingsProvider } from "../lib/settings.ts";

const draftKey = composerDraftKey(paneStorageId("local", "fixture"));
let page: Page;

const VIEW: PullRequestView = {
  number: 12, title: "Fix the thing", url: "https://github.com/acme/widgets/pull/12", state: "open", draft: false,
  head_ref: "fix/thing", base_ref: "main", head_oid: "f".repeat(40), merge_state: "blocked", merge_queue: false, mergeable: false, merge_method: "squash",
  checks: [
    { name: "test", workflow: "CI", state: "fail", url: "https://github.com/acme/widgets/actions/runs/1/job/103", job_id: "103" },
    { name: "lint", workflow: "CI", state: "pass", url: "https://github.com/acme/widgets/actions/runs/1/job/101", job_id: "101" },
  ],
  threads: [],
  threads_truncated: false,
};
const LOG: PullRequestCheckLog = { job_id: "103", text: "expected 2, got 3\nerror: 1 test failed", truncated: true };

beforeEach(() => {
  page = openPage();
  const data = new Map<string, string>();
  spyOn(paneLifetimes.paneStorage, "getItem").mockImplementation((key) => data.get(key) ?? null);
  spyOn(paneLifetimes.paneStorage, "setItem").mockImplementation((key, value) => { data.set(key, value); });
  spyOn(paneLifetimes.paneStorage, "removeItem").mockImplementation((key) => { data.delete(key); });
  composerDrafts.set(draftKey, "", "replace");
});

afterEach(async () => {
  await page.close();
  composerDrafts.set(draftKey, "", "replace");
  jest.restoreAllMocks();
});

function serve(view: PullRequestView): { method: string; url: string }[] {
  const requests: { method: string; url: string }[] = [];
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({ method: init?.method ?? "GET", url });
    return Response.json(url.includes("/workspace/pr/log") ? LOG : view);
  }, globalThis.fetch));
  return requests;
}

const panel = () => createElement(SettingsProvider, { children: createElement(PullRequestPanel, { paneId: "fixture", directory: "/repo" }) });
const buttons = () => [...page.container.querySelectorAll("button")];
const textOf = (node: Element): string => node.textContent ?? "";
const buttonNamed = (name: string) => buttons().filter((button) => [...button.childNodes].every((child) => child.nodeType === 3) && textOf(button) === name);

test("puts a failing check's name and the end of its log into the pane's draft, and sends nothing", async () => {
  const requests = serve(VIEW);
  composerDrafts.set(draftKey, "my own words", "replace");
  await page.render(panel());
  const send = buttonNamed("Send to agent");
  expect(send).toHaveLength(1);
  await act(async () => { send[0]!.click(); });
  const draft = composerDrafts.read(draftKey).text;
  expect(draft.startsWith("my own words\n\n")).toBe(true);
  expect(draft).toContain("The check \"CI / test\" failed on pull request #12 (https://github.com/acme/widgets/actions/runs/1/job/103).");
  expect(draft).toContain("```\nexpected 2, got 3\nerror: 1 test failed\n```");
  expect(requests.map((request) => request.method)).toEqual(["GET", "GET"]);
  expect(requests[1]!.url).toContain("/workspace/pr/log?pane_id=fixture&directory=%2Frepo&job_id=103&host=github.com");
});

test("keeps Merge off, with GitHub's reason, until GitHub would merge", async () => {
  serve(VIEW);
  await page.render(panel());
  expect(buttonNamed("Squash and merge")).toHaveLength(0);
  const merge = buttons().filter((node) => textOf(node) === "Squash and merge");
  expect(merge).toHaveLength(1);
  expect(merge[0]!.disabled).toBe(true);
  expect(textOf(page.container)).toContain("Required checks or reviews have not passed yet.");
  await page.render(null);

  serve({ ...VIEW, merge_state: "clean", mergeable: true });
  await page.render(panel());
  expect(buttons().filter((node) => textOf(node) === "Squash and merge")[0]!.disabled).toBe(false);
});

const signedOut = { code: "gh_signed_out", message: "not signed in" };
const signInMessage = "GitHub CLI (gh) on this PC is not signed in. Run gh auth login there to see pull requests here.";
test.each([
  ["workstation", "", 409, signedOut, signInMessage],
  ["3f1c2b9a-6d0e-4c1a-9b7e-2f4d8a0c5e11", "Build box", 502, { code: "gh_failed", message: "HTTP 502: bad gateway" }, "HTTP 502: bad gateway"],
  ["4f1c2d9e-0b7a-4c55-9a39-2f6d1e8b7c10", "Office PC", 409, signedOut, signInMessage],
] as const)("names the PC for %s in the directory bar and the remote error", async (id, machineName, status, error, message) => {
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => Response.json({ error }, { status }), globalThis.fetch));
  await page.render(createElement(SettingsProvider, {
    children: createElement(MachineContext.Provider, {
      value: id,
      children: createElement(PullRequestPanel, { paneId: "fixture", directory: "/repo", ...(machineName && { machineName }) }),
    }),
  }));
  const label = machineName || id;
  expect(textOf(page.one('[class="pull-request-heading"]'))).toBe(`${label} · /repo`);
  expect(textOf(page.one('[role="alert"]'))).toBe(`[${label}] ${message}`);
});
