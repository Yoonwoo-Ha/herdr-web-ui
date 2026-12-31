import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

/** A repository as herdr itself tells it of a workspace: only of those that a worktree was opened from, and of the worktrees. */
export interface Mark { repo: string; checkout: string; linked: boolean }
interface Shell { terminal: string; folder: string; /** It is where it was opened. */ stays: boolean }
export interface Space { id: string; mark: Mark | null; shells: Shell[] }

/**
 * For tests: the workspaces of herdr in memory, over a socket of its own. Which numbers it gives, what it keeps over a new
 * start and which workspaces it closes is as herdr 0.9.5 was seen to do: within one run no number is given twice, a
 * workspace that was kept has its number and new terminals, and after those that were kept it goes on counting, from 1 where none was.
 */
export class HerdrLives {
  readonly socket: string;
  readonly #folder = mkdtempSync(join(tmpdir(), "herdr-"));
  readonly #server: { stop(force?: boolean): void };
  spaces: Space[] = [];
  /** Another one once it was started anew. */
  run = 1;
  #given = 0;
  #terminals = 0;

  constructor() {
    this.socket = process.platform === "win32" ? `\\\\.\\pipe\\ovis-test-${crypto.randomUUID()}` : join(this.#folder, "herdr.sock");
    this.#server = Bun.listen({ unix: this.socket, socket: { data: (connection, line) => {
      const { id, method, params } = JSON.parse(line.toString()) as { id: string; method: string; params: { workspace_id?: string; pane_id?: string } };
      connection.write(`${JSON.stringify({ id, ...params.pane_id === undefined ? this.#answer(method, params.workspace_id) : this.#pane(params.pane_id) })}\n`);
    } } });
  }
  [Symbol.dispose](): void { this.#server.stop(true); rmSync(this.#folder, { recursive: true, force: true }); }

  /** Another herdr, with nothing in it. */
  empty(): void { this.spaces = []; this.#given = 0; this.run += 1; }
  open(folder: string, mark: Mark | null = null): Space {
    const space: Space = { id: `w${++this.#given}`, mark, shells: [] };
    this.spaces.push(space);
    this.shell(space, folder);
    return space;
  }
  shell(space: Space, folder: string): void { space.shells.push({ terminal: `term_${++this.#terminals}`, folder, stays: true }); }
  close(space: Space): void { this.spaces = this.spaces.filter((one) => one !== space); }
  /** It is started anew, and brings back what it had, unless that is gone. */
  startAnew(keeps: boolean): void {
    this.run += 1;
    if (!keeps) this.spaces = [];
    this.#given = Math.max(0, ...this.spaces.map(({ id }) => Number(id.slice(1))));
    for (const { shells } of this.spaces) for (const shell of shells) Object.assign(shell, { terminal: `term_${++this.#terminals}`, stays: true });
  }

  #answer(method: string, id: string | undefined): object {
    if (method === "session.snapshot") return { result: { snapshot: this.#snapshot() } };
    const space = this.spaces.find((one) => one.id === id);
    if (method !== "workspace.close" || !space) return { error: { code: "workspace_not_found", message: `workspace ${id} not found` } };
    if (space.mark && !space.mark.linked && this.spaces.some(({ mark }) => mark?.linked && mark.repo === space.mark!.repo)) return { error: { code: "workspace_group", message: "workspace has linked worktree workspaces; use --group (close_group=true in the API) to close the group" } };
    this.close(space);
    return { result: {} };
  }
  /** Each in a tab of its own. */
  #panes() { return this.spaces.flatMap(({ id, shells }) => shells.map(({ terminal, folder }, at) => ({ tab_id: `${id}:t${at + 1}`, workspace_id: id, label: `${at + 1}`, pane_id: `${id}:p${at + 1}`, terminal_id: terminal, cwd: folder }))); }
  /** All that is asked of one before it is opened, whatever was asked. */
  #pane(id: string): object {
    const pane = this.#panes().find(({ pane_id }) => pane_id === id), size = { width: 120, height: 40 };
    return pane ? { result: { pane, process_info: {}, read: { text: "" }, layout: { focused_pane_id: id, area: size, zoomed: false, panes: [{ pane_id: id, rect: size }] } } }
      : { error: { code: "pane_not_found", message: `pane ${id} not found` } };
  }
  #snapshot(): object {
    const all = this.#panes();
    return {
      version: "0.9.5", focused_pane_id: all[0]?.pane_id ?? null, agents: [], tabs: all, panes: all.map((pane) => ({ ...pane, agent: null, agent_status: "unknown" })),
      workspaces: this.spaces.map(({ id, mark, shells }) => ({ workspace_id: id, label: basename(shells[0]!.folder), active_tab_id: `${id}:t1`, worktree: mark && { repo_key: mark.repo, checkout_path: mark.checkout, is_linked_worktree: mark.linked } })),
      layouts: all.map(({ tab_id, pane_id }) => ({ tab_id, zoomed: false, focused_pane_id: pane_id, panes: [{ pane_id }], splits: [] })),
    };
  }
}
