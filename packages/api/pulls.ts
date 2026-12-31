import * as z from "zod/mini";
import type { Records, Stretch } from "../agents/agent.ts";
import { type Entity, isSaid, type Workspace } from "../wire/v1.ts";
import { checkoutOf } from "./repos.ts";
import { type Found, OfWorkspaces } from "./runtime.ts";

type Pull = NonNullable<Workspace["pulls"]>[number];

const FRESH_MS = 60_000;
/** Where `gh` is not there, not signed in, or knows no such repository, that seldom changes. */
const WITHOUT_MS = 10 * 60_000;
/** So many in one question, which GitHub answers in time and Windows takes as one argument. */
const MOST = 50;
/** So many that were spoken of in a workspace, looked for in so many pages of a chat. */
const SPOKEN = 8, PAGES = 10;
/** After so long without a look a record may have grown by a night of work: it is gone through page by page again. */
const LONG_MS = 10 * FRESH_MS;
const ORDER: readonly Pull["state"][] = ["failing", "changes", "pending", "open", "draft", "merged", "closed"];
const ADDRESS = /https:\/\/github\.com\/([A-Za-z0-9][\w.-]{0,99})\/([A-Za-z0-9][\w.-]{0,99})\/pull\/([1-9]\d{0,8})(?![\w-])/g;

// a check that was cancelled fails the state only where the checks are asked for too
const FIELDS = "number url title state baseRefName isDraft isCrossRepository reviewDecision commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:1){totalCount}}}}}";
const Asked = z.object({
  number: z.number(), url: z.string(), title: z.string(), state: z.string(), baseRefName: z.optional(z.string()), isDraft: z.boolean(), isCrossRepository: z.boolean(), reviewDecision: z.nullish(z.string()),
  commits: z.object({ nodes: z.array(z.object({ commit: z.object({ statusCheckRollup: z.nullish(z.object({ state: z.string() })) }) })) }),
});
const OfBranches = z.object({ data: z.object({ repository: z.record(z.string(), z.object({ nodes: z.array(Asked) })) }) });
/** Of what is gone or not to be seen there is a null, and an error beside it. */
const Spoken = z.object({ data: z.record(z.string(), z.nullable(z.object({ pullRequest: z.nullable(Asked) }))) });

type Chat = { records: Records; record: string } | null;
/** As it stood at that time: two questions may have an answer to the same one. */
type Known = Pull & { asked: number; base: string | undefined };
/** The address of a pull request, when it was spoken of, and in which entry. */
interface Mention { address: string; at: number; entry?: string }

/**
 * The pull requests of each workspace: those of its branch, and those its agents spoke of, as work on `main` has no
 * branch that leads to one. Asked with the `gh` that this PC is signed in with: once a minute, once for all branches of a
 * repository. Nobody waits for it: `place` tells what is known by now.
 */
export class Pulls {
  /** By repository, the pull requests by branch, and when to ask again. */
  #repos = new Map<string, { branches: readonly string[]; pulls: Map<string, Known[]>; next: number }>();
  /** By workspace, those that were spoken of there. */
  #spoken = { next: 0, asking: false, of: new OfWorkspaces<{ pulls: readonly Known[] }>() };
  /** By pane, what was found in its chat, how its terminal and its record stood then, and how far that was read, and when. */
  #found = new Map<string, { mark: string; chat: NonNullable<Chat>; said: string; after: string | null; at: number; all: readonly Mention[] }>();

  constructor(private readonly chats: { find(pane: string): Promise<{ agent?: { records?: Records | undefined } | undefined; chat: Chat }> }, private readonly gh: readonly string[] = ["gh"]) {}

  /** `marks`: by each pane with an agent, what changes with its terminal and with the conversation in it. `panes`: all of the runtime. */
  place(workspaces: readonly Workspace[], marks: ReadonlyMap<string, string>, panes: readonly Pick<Found, "id" | "term" | "made">[] = []): Workspace[] {
    const repos = new Map<string, { folder: string; branches: Set<string> }>(), spoken = this.#spoken.of.all(workspaces, panes, () => ({ pulls: [] }));
    for (const { repo, folder, branch } of workspaces) if (repo && folder && branch) {
      const { branches } = repos.get(repo.id) ?? repos.set(repo.id, { folder, branches: new Set() }).get(repo.id)!;
      branches.add(branch);
    }
    for (const id of this.#repos.keys()) if (!repos.has(id)) this.#repos.delete(id);
    for (const [id, { folder, branches }] of repos) {
      const before = this.#repos.get(id), names = [...branches];
      if (before && before.next > Date.now() && names.every((name) => before.branches.includes(name))) continue;
      const now = { branches: names, pulls: before?.pulls ?? new Map<string, Known[]>(), next: Date.now() + FRESH_MS };
      this.#repos.set(id, now);
      void this.#ofBranches(folder, names).then((pulls) => { now.pulls = pulls; }, () => { now.next = Date.now() + WITHOUT_MS; });
    }
    if (this.#spoken.next <= Date.now() && !this.#spoken.asking) {
      this.#spoken.next = Date.now() + FRESH_MS;
      this.#spoken.asking = true;
      void this.#ofChats(workspaces, marks).then((of) => { for (const [at, { id }] of workspaces.entries()) spoken[at]!.pulls = of.get(id) ?? []; }, () => { this.#spoken.next = Date.now() + WITHOUT_MS; }).finally(() => { this.#spoken.asking = false; });
    }
    return workspaces.map((workspace, at) => {
      const { repo, branch } = workspace, own = repo && branch ? this.#repos.get(repo.id)?.pulls.get(branch) ?? [] : [], all = [...own, ...spoken[at]!.pulls];
      const pulls = [...new Map(all.toSorted((a, b) => a.asked - b.asked).map(({ number, url, title, state }) => [url, { number, url, title, state }])).values()].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.number - a.number);
      const base = own.findLast(({ state }) => state !== "merged" && state !== "closed")?.base;
      return pulls.length > 0 ? { ...workspace, pulls, ...base && { base } } : workspace;
    });
  }

  async #ofBranches(folder: string, all: readonly string[]): Promise<Map<string, Known[]>> {
    const asked = Date.now();
    const branches = all.slice(0, MOST), rest = all.slice(MOST);
    // a name stands in the question as a JSON text, which is one of GraphQL too
    const parts = branches.map((name, i) => `b${i}:pullRequests(headRefName:${JSON.stringify(name)},last:5){nodes{${FIELDS}}}`);
    const { repository } = OfBranches.parse(await this.#ask(`query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${parts.join(" ")}}}`, folder, "-F", "owner={owner}", "-F", "name={repo}")).data;
    return new Map([...rest.length ? await this.#ofBranches(folder, rest) : [], ...branches.map((name, i) =>
      // somebody else's fork may have a branch of the same name
      [name, (repository[`b${i}`]?.nodes ?? []).filter(({ isCrossRepository }) => !isCrossRepository).flatMap((one) => told(one, asked))] as const)]);
  }

  async #ofChats(workspaces: readonly Workspace[], marks: ReadonlyMap<string, string>): Promise<Map<string, Known[]>> {
    const spoken = new Map<string, string[]>(), open = new Set(workspaces.flatMap(({ panes }) => panes.filter((pane) => marks.has(pane))));
    for (const pane of this.#found.keys()) if (!open.has(pane)) this.#found.delete(pane);
    for (const { id, panes } of workspaces) {
      const all: Mention[] = [];
      // one after the other: nobody waits for it, and it must not hold up what somebody waits for
      for (const pane of panes) if (open.has(pane)) all.push(...await this.#mentionsIn(pane, marks.get(pane)!).catch(() => this.#found.get(pane)?.all ?? []));
      if (all.length > 0) spoken.set(id, newest(all).map(({ address }) => address));
    }
    const addresses = [...new Set([...spoken.values()].flat())], known = new Map<string, Known[]>();
    for (let from = 0; from < addresses.length; from += MOST) {
      const some = addresses.slice(from, from + MOST), parts = some.map((address, i) => {
        const [, , , owner, name, , number] = address.split("/");
        return `p${i}:repository(owner:"${owner}",name:"${name}"){pullRequest(number:${number}){${FIELDS}}}`;
      });
      // these addresses are all of github.com, whichever GitHub `gh` asks as a rule
      const asked = Date.now(), { data } = Spoken.parse(await this.#ask(`{${parts.join(" ")}}`, undefined, "--hostname", "github.com"));
      for (const [i, address] of some.entries()) { const pull = data[`p${i}`]?.pullRequest; if (pull) known.set(address, told(pull, asked)); }
    }
    return new Map([...spoken].map(([id, addresses]) => [id, addresses.flatMap((address) => known.get(address) ?? [])]));
  }

  /** What the pane's agent and its person wrote last is looked through, and what the commands printed that opened one. */
  async #mentionsIn(pane: string, mark: string): Promise<readonly Mention[]> {
    const before = this.#found.get(pane), now = Date.now();
    // an agent may be at work for an hour, in which only its record changes
    if (before && before.mark === mark && await before.chat.records.mark(before.chat.record).catch(() => null) === before.said) { before.at = now; return before.all; }
    const { agent, chat } = await this.chats.find(pane);
    if (!chat) {
      // another agent is there now, and not only the record of this one not found for now
      if (agent?.records !== before?.chat.records) this.#found.delete(pane);
      return this.#found.get(pane)?.all ?? [];
    }
    const { records, record } = chat, said = await records.mark(record), found: Mention[] = [];
    const look = (stretch: Stretch | null): void => {
      const texts: { at: number | null; text: string; entry?: string }[] = [...stretch?.entries.flatMap((entry) => isSaid(entry) ? [{ at: entry.at, text: entry.text, entry: entry.id }] : []) ?? [], ...stretch?.opened ?? []];
      found.push(...texts.flatMap(({ at, text, entry }) => [...text.matchAll(ADDRESS)].map(([address]) => ({ address: address.toLowerCase(), at: at ?? 0, ...entry && { entry } }))).reverse());
    };
    const since = before?.chat.record === record && before.after !== null && now - before.at < LONG_MS ? await records.read(record, { after: before.after }) : null;
    let after = since?.after ?? null;
    if (since) look(since);
    else for (let page = 0, at: string | null = null; page < PAGES && newest(found).length < SPOKEN && (page === 0 || at !== null); page++) {
      const stretch = await records.read(record, at === null ? {} : { before: at });
      if (page === 0) after = stretch?.after ?? null;
      look(stretch);
      at = stretch?.before ?? null;
      // whoever waits for something else goes first
      await Bun.sleep(5);
    }
    // what was still being written then is told again, and an address in it may have been cut
    const again = new Set(since?.entries.map(({ id }) => id));
    const all = newest([...found, ...before?.chat.record === record ? before.all.filter(({ entry }) => !entry || !again.has(entry)) : []]);
    this.#found.set(pane, { mark, chat, said, after, at: now, all });
    return all;
  }

  async #ask(query: string, folder?: string, ...more: string[]): Promise<unknown> {
    const run = Bun.spawn([...this.gh, "api", "graphql", ...more, "-f", `query=${query}`], {
      ...folder === undefined ? {} : { cwd: folder }, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 20_000, killSignal: "SIGKILL",
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0" },
    });
    return new Response(run.stdout).json();
  }
}

const told = (pull: z.infer<typeof Asked>, asked: number): Known[] => pull.url.startsWith("https://") ? [{ number: pull.number, url: pull.url, title: pull.title, state: stateOf(pull), asked, base: pull.baseRefName }] : [];

/** Those spoken of last, each once. */
const newest = (all: readonly Mention[]): Mention[] => {
  const seen = new Set<string>();
  return all.toSorted((a, b) => b.at - a.at).filter(({ address }) => !seen.has(address) && seen.add(address)).slice(0, SPOKEN);
};

function stateOf({ state, isDraft, reviewDecision, commits }: z.infer<typeof Asked>): Pull["state"] {
  if (state !== "OPEN") return state === "MERGED" ? "merged" : "closed";
  if (isDraft) return "draft";
  const checks = commits.nodes.at(-1)?.commit.statusCheckRollup?.state;
  if (checks === "FAILURE" || checks === "ERROR") return "failing";
  if (reviewDecision === "CHANGES_REQUESTED") return "changes";
  return checks === "PENDING" || checks === "EXPECTED" ? "pending" : "open";
}

/** The branch that the pull request of `branch` is to go into, as far as the list knows, in the repository that `folder` is in: a pane may be in another one than its workspace. */
export async function intoOf(entities: readonly Entity[], branch: string, folder: string): Promise<string | undefined> {
  const of = entities.flatMap((entity) => entity.kind === "workspace" && entity.branch === branch && entity.base ? [entity] : []), repo = of.length > 0 ? (await checkoutOf(folder))?.repo.id : undefined;
  return of.find((one) => one.repo?.id === repo)?.base;
}
