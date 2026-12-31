/**
 * What the anonymous counts say of features that need no page (packages/protocol/telemetry.ts, the `host` side of a day):
 * programs that call this server (`ovis sdk call`, an SDK script, an MCP tool), tasks between agents, the browser an agent
 * drives, a page opened over the home network's HTTPS or on a device that may only watch, and the messages that waited in Ovis's queue. Only the fixed word is
 * told, never the program's name, a pane, a message or a time.
 *
 * Uses are added up in memory and join today's counts about once a minute, so a busy script writes the state file no
 * oftener. A minute begins by asking whether usage is counted at all (Telemetry.countingUsage): one that began while it was
 * not keeps nothing, and one from before an off is dropped by its generation, so nothing from before the notice or an off is told.
 */
import { BROWSER_PANELS_PATH } from "../../../packages/protocol/browser-panel.ts";
import { DELEGATE_PATH, SDK_CLIENT_HEADER } from "../../../packages/protocol/delegation.ts";
import { JOB_PATH } from "../../../packages/protocol/machine-jobs.ts";
import { TASK_PATH } from "../../../packages/protocol/native-task.ts";
import type { PendingMessage, PendingRemoval } from "../../../packages/protocol/socket-frames.ts";
import type { TelemetryCountsChange, TelemetryHostCounter } from "../../../packages/protocol/telemetry.ts";
import type { Timer } from "./telemetry-records.ts";

const FLUSH_MS = 60_000;
/** the most queued messages remembered as told: a forgotten one could be told twice, never lost */
const MAX_WAITING = 256;

/** What an agent asks this server to do, by the route that answers it (setRequestRoute). A page's own request is none of these. */
export const HOST_USE_ROUTES: Readonly<Record<string, TelemetryHostCounter>> = {
  [`${TASK_PATH}/start`]: "task_start",
  [`${TASK_PATH}/assign`]: "task_start",
  [`${TASK_PATH}/report`]: "task_report",
  [DELEGATE_PATH]: "task_delegate",
  [JOB_PATH]: "pc_job",
  [BROWSER_PANELS_PATH]: "browser_agent_open",
  [`${BROWSER_PANELS_PATH}/:id/control`]: "browser_agent_start",
  [`${BROWSER_PANELS_PATH}/:id/control/act`]: "browser_agent_act",
};

interface Batch { generation: number | null; day: string; add: Record<string, number>; shown: Set<string>; timer: Timer }

/** What is used on one side of a day, a minute's worth at a time. `Name` is what is counted there. */
export class Uses<Name extends string = string> {
  private batch: Batch | null = null;

  constructor(protected readonly options: {
    /** the counting generation now, or null while nothing is counted */
    generation: () => number | null;
    now: () => number;
    tell: (batch: Omit<TelemetryCountsChange, "width">) => void;
    arm: (fn: () => void, ms: number) => Timer;
  }) {}

  /** What was used or shown since the last minute's telling; to be told also where it stays empty: that side was open. */
  open(): Batch {
    const day = new Date(this.options.now()).toISOString().slice(0, 10);
    if (this.batch !== null && this.batch.day !== day) this.flush();
    return this.batch ??= { generation: this.options.generation(), day, add: {}, shown: new Set(), timer: this.options.arm(() => this.flush(), FLUSH_MS) };
  }

  count(name: Name): void {
    const { add } = this.open();
    add[name] = (add[name] ?? 0) + 1;
  }

  flush(): void {
    const batch = this.batch;
    if (batch === null) return;
    this.batch = null;
    batch.timer.clear();
    if (batch.generation !== null) this.options.tell({ add: batch.add, shown: [...batch.shown].sort(), generation: batch.generation, day: batch.day });
  }
}

export class HostUse extends Uses<TelemetryHostCounter> {
  /** the queued messages seen: the counting generation each began in (null: nothing was counted), and whether it was told as stuck.
   * Of one from before the notice or an off nothing is told after it. */
  private readonly waiting = new Map<string, { of: number | null; stuck: boolean }>();

  /** One request this server answered, by its route: refused ones are no use. `lanHttps`: it came over the home network's HTTPS. `watches`: from a device that may only watch. */
  request(request: Request, route: string | undefined, status: number, lanHttps: boolean, watches = false): void {
    if (status >= 400) return;
    const client = (request.headers.get(SDK_CLIENT_HEADER) ?? "").trim();
    if (client === "") {
      // a page's connection, that of the screens is a stream: its files and reads would say how often it loads, not that it was used
      const { pathname } = new URL(request.url);
      if (lanHttps && (status === 101 || pathname === "/v1/events")) this.count("lan_https");
      if (watches && (pathname === "/ws" || pathname === "/v1/events")) this.count("watching_open");
      return;
    }
    if (client.startsWith("mcp:")) {
      this.open().shown.add("mcp");
      if (request.headers.has("x-ovis-tool")) this.count("mcp_call");
    } else this.count(client === "ovis-sdk" ? "sdk_call" : "sdk_program");
    const use = request.method === "POST" && route !== undefined && Object.hasOwn(HOST_USE_ROUTES, route) ? HOST_USE_ROUTES[route] : undefined;
    if (use) this.count(use);
  }

  /** What a pane's queue tells its page: a message is told once as waiting, once as stuck if it was, and once as over. */
  queue(messages: readonly PendingMessage[], removed: readonly PendingRemoval[] = []): void {
    const generation = this.options.generation();
    for (const { id, state, error } of messages) {
      let known = this.waiting.get(id);
      if (known === undefined) {
        if (this.waiting.size >= MAX_WAITING) this.waiting.delete(this.waiting.keys().next().value!);
        this.waiting.set(id, known = { of: generation, stuck: false });
        this.count("queue_wait");
      }
      if (known.of !== generation || known.stuck || !(state === "uncertain" || (state === "held" && error !== undefined))) continue;
      known.stuck = true;
      this.count("queue_stuck");
    }
    for (const { id, outcome } of removed) {
      const known = this.waiting.get(id);
      if (known === undefined) continue;
      this.waiting.delete(id);
      if (known.of !== generation) continue;
      this.count(outcome === "discarded" ? "queue_withdrawn" : outcome === "dismissed" ? "queue_unsure" : "queue_sent");
    }
  }
}
