import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { Entity, Pane } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";

const page = new Window({ url: "http://127.0.0.1/pane/pay/chat" }), document = page.document as unknown as Document;
const paneIn = (id: string): Pane => ({ kind: "pane", id, title: id, folder: `/home/me/${id}`, agent: { id: "claude", name: "Claude" }, status: "idle", since: 1 });
const pc = { id: null, address: "", name: "PC", connection: "live", brief: false, seen: 1, watch: false, entities: new Map<string, Entity>([["pc", { kind: "pc", name: "PC", runtime: "herdr", version: "1", problem: null, workspaces: [] }]]) } satisfies PcView;
const FILES = ["README.md", "docs/plan.md", "src/pay.ts", "src/pay.test.ts"], FOLDERS = ["docs", "src"], BRANCHES = ["main", "next"];
/** What the PC was asked to compare last, in each folder. */
const asked = new Map<string, string>();
const stands: Record<string, unknown> = {
  ...Object.fromEntries((["document", "navigator", "localStorage", "sessionStorage", "location", "history", "screen", "CSS", "Node", "Element", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLIFrameElement", "SVGElement", "ResizeObserver", "MutationObserver", "IntersectionObserver", "DOMRect"] as const).map((name) => [name, page[name]])),
  window: page, matchMedia: page.matchMedia.bind(page), getComputedStyle: page.getComputedStyle.bind(page), requestAnimationFrame: () => 0, cancelAnimationFrame() {}, IS_REACT_ACT_ENVIRONMENT: true,
  fetch: async (url: string) => {
    const [, id, query = ""] = /\/panes\/([^/]+)\/changes\??(.*)$/.exec(url) ?? [], given = new URLSearchParams(query), of = given.get("of");
    if (id === undefined) return new Response(null, { status: 404 });
    if (given.has("branches")) return Response.json({ branches: BRANCHES });
    if (given.has("path")) return new Response("@@ -1,1 +1,1 @@\n-one\n+two\n");
    asked.set(id, query);
    return Response.json({ root: `/home/me/${id}`, branch: "topic", main: of === "branch" ? given.get("base") ?? "main" : null, from: "abc", ...of === "staged" ? { to: "staged" } : of === "commits" ? { to: given.get("head") || "HEAD" } : {}, files: FILES.map((path) => ({ path, was: null, what: "changed", added: 1, removed: 1 })), cut: false });
  },
};
let had: (readonly [string, PropertyDescriptor | undefined])[] = [], root: Root, show: (repo: string | null) => Promise<void>;
beforeAll(async () => {
  had = Object.keys(stands).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(stands)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  await (await import("../words.ts")).learn();
  const { createRoot } = await import("react-dom/client"), { ChangesBox } = await import("./changes.tsx");
  root = createRoot(document.body.appendChild(document.createElement("div")));
  // each has a box of its own, which goes with its workspace
  show = (repo) => act(async () => { root.render(repo && createElement(ChangesBox, { key: repo, pc, pane: paneIn(repo), ends: { show() {} } })); });
});
afterAll(async () => {
  await act(async () => root.unmount());
  for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
  await page.happyDOM.close();
});

const SCOPES = ["Working tree", "Staged", "Commits", "Branch"] as const;
type Step = { scope: typeof SCOPES[number] } | { file: string } | { folds: string } | { branch: string } | { commits: readonly [string, string] } | { goes: "to another workspace and back" | "to the changes of the other one" };
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 2, arbitrary: fc.record({ scope: fc.constantFrom(...SCOPES) }) }, fc.record({ file: fc.constantFrom(...FILES) }), fc.record({ folds: fc.constantFrom(...FOLDERS) }), fc.record({ branch: fc.constantFrom(...BRANCHES) }),
  fc.record({ commits: fc.constantFrom(["v1", ""] as const, ["v1", "v2"] as const) }), { weight: 2, arbitrary: fc.record({ goes: fc.constantFrom("to another workspace and back" as const, "to the changes of the other one" as const) }) },
);
const all = <T extends Element>(of: string): T[] => [...document.querySelectorAll<T>(of)], button = (name: string, within = ""): HTMLButtonElement | undefined => all<HTMLButtonElement>(`${within} button`).find((one) => (one.getAttribute("aria-label") ?? one.textContent) === name);
const press = (one: HTMLElement): Promise<void> => act(async () => { one.click(); }), fields = (): HTMLInputElement[] => all("form input");
const write = (field: HTMLInputElement, words: string): Promise<void> => act(async () => { Object.getOwnPropertyDescriptor(page.HTMLInputElement.prototype, "value")!.set!.call(field, words); field.dispatchEvent(new page.Event("input", { bubbles: true }) as unknown as Event); });
/** A folder of the list, whose button tells its name and how many are in it. */
const folder = (name: string): HTMLElement => all<HTMLElement>("li > button[aria-expanded]").find((one) => one.textContent.startsWith(name))!;
const seen = (): object => ({
  scope: all('nav[aria-label="Compare"] [aria-pressed=true]').map((one) => one.textContent).join(), fields: fields().map(({ value }) => value),
  file: document.querySelector("li button[aria-current]")?.getAttribute("aria-label") ?? null, folded: all("li > button[aria-expanded=false]").map((one) => one.textContent.replace(/\d+$/, "")),
});

let runs = 0;
test("what somebody chose to compare, and the file and the folders of it, stand as they were left, whoever goes to another workspace or to the changes of another folder meanwhile (#3028)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 9 }), async (steps) => {
    runs += 1;
    const other: Record<string, string> = { [`shop ${runs}`]: `site ${runs}`, [`site ${runs}`]: `shop ${runs}` };
    const left = new Map(Object.keys(other).map((repo) => [repo, { scope: "Working tree", branch: "", commits: ["", ""] as readonly [string, string], file: FILES[0]!, folded: new Set<string>() }]));
    let repo = `shop ${runs}`;
    await show(repo);
    for (const one of steps) {
      const now = left.get(repo)!;
      if ("scope" in one) { now.scope = one.scope; await press(button(one.scope, 'nav[aria-label="Compare"]')!); }
      else if ("file" in one) { const row = button(one.file); if (!row) continue; now.file = one.file; await press(row); }
      else if ("folds" in one) { const row = folder(one.folds); if (!row) continue; if (!now.folded.delete(one.folds)) now.folded.add(one.folds); await press(row); }
      else if ("branch" in one) { if (now.scope !== "Branch") continue; now.branch = one.branch; await write(fields()[0]!, one.branch); }
      else if ("commits" in one) {
        if (now.scope !== "Commits") continue;
        now.commits = one.commits;
        for (const [i, name] of one.commits.entries()) await write(fields()[i]!, name);
        await press(button("Compare", "form")!);
      }
      else if (one.goes === "to another workspace and back") { await show(null); await show(repo); }
      else { repo = other[repo]!; await show(repo); }
      const { scope, branch, commits, file, folded } = left.get(repo)!, waits = scope === "Commits" && commits[0] === "";
      expect(seen()).toEqual({ scope, fields: scope === "Branch" ? [branch] : scope === "Commits" ? [...commits] : [], file: waits || folded.has(file.split("/")[0]!) ? null : file, folded: waits ? [] : FOLDERS.filter((name) => folded.has(name)) });
      if (!waits) expect(asked.get(encodeURIComponent(repo))).toBe(scope === "Working tree" ? "" : String(new URLSearchParams({ of: scope.toLowerCase(), ...scope === "Commits" && { base: commits[0], head: commits[1] }, ...scope === "Branch" && branch && { base: branch } })));
    }
  }), { numRuns: 40, examples: [[[{ scope: "Branch" }, { branch: "next" }, { file: "src/pay.ts" }, { goes: "to another workspace and back" }]]] });
});
