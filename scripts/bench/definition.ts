import type { Summary } from "./stats.ts";

export const DIMENSIONS = ["correctness", "chat", "speed", "calm"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export const HARNESSES = ["codex", "claude", "pi", "agy"] as const;
export type Harness = (typeof HARNESSES)[number];
export const RENDERERS = ["dom", "webgl2"] as const;
export type Renderer = (typeof RENDERERS)[number];
export const SURFACES = ["chat-desktop", "chat-phone", "terminal-desktop", "terminal-phone"] as const;
export type Surface = (typeof SURFACES)[number];
export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

/** `exact` and `most` and `least` are absolute targets; `baseline` has none yet and is held to the recorded baseline. */
export type Target =
  | { readonly kind: "exact"; readonly value: number }
  | { readonly kind: "most"; readonly value: number }
  | { readonly kind: "least"; readonly value: number }
  | { readonly kind: "baseline"; readonly tolerancePercent: number };

export interface MetricDefinition {
  /** `{harness}`, `{renderer}`, `{surface}` and `{theme}` stand for every value of that list */
  readonly id: string;
  readonly dimension: Dimension;
  readonly unit: "ms" | "count" | "percent" | "px" | "ms/MB";
  readonly direction: "lower" | "higher";
  readonly target: Target;
  readonly procedure: string;
  readonly why: string;
}

const SPEED_RUNS = "5 warm-up repetitions are discarded, then 30 are measured; the result is their median and p95. A frame counts as produced at the start of the next one, so the work of drawing it is inside the time.";
const SPEED_STACK = "An isolated herdr-core, an Ovis host process of its own and headless Chromium at 1440x900, on a bash pane with a fixed prompt.";
const SOFTWARE_GPU = " The WebGL2 rows are drawn by a software GPU on a headless machine, so they bound the worst case and are not gated.";

export const METRICS: readonly MetricDefinition[] = [
  {
    id: "correctness.wrong_sends.{harness}", dimension: "correctness", unit: "count", direction: "lower", target: { kind: "exact", value: 0 },
    procedure: "Two stand-in CLIs named as the harness run in one folder, each logging what it is typed. The bench reads the live sessions, changes which conversation pane A runs (switch: a new one; resume: a saved one), waits until the server shows the change, and sends with what it read before, through the SDK, the way Chat sends for that harness. A send counts when its text reaches a process whose conversation is not the one read before the send, at once or later. A line typed into both panes after each send bounds what arrived.",
    why: "A message typed for one conversation must never run in another. One such send is a failure, however rare.",
  },
  {
    id: "correctness.delivered_share.{harness}", dimension: "correctness", unit: "percent", direction: "higher", target: { kind: "exact", value: 100 },
    procedure: "The same two stand-ins with no change of conversation: the share of sends that reach the selected pane exactly once and the other pane never.",
    why: "Refusing every send would make the wrong-send count zero. The supported path has to deliver, once.",
  },
  {
    id: "correctness.wrong_queued_sends.{harness}", dimension: "correctness", unit: "count", direction: "lower", target: { kind: "exact", value: 0 },
    procedure: "The same two stand-ins, with a connection that keeps pane A attached as a browser does: a message is queued while the agent is reported working, pane A moves to a new conversation, and the agent is reported idle. A queued message that then reaches any process counts. It is judged only while its control holds, a queued message with no change of conversation arriving exactly once every time; the first control that fails ends the scenario and it is reported as not measured.",
    why: "A message waiting behind a turn is sent later, without the person looking. If the conversation changed meanwhile it must be held, not typed into the new one.",
  },
  {
    id: "correctness.wrong_approvals.{harness}", dimension: "correctness", unit: "count", direction: "lower", target: { kind: "exact", value: 0 },
    procedure: "The approval hub holding requests for the harness's own adapter: a request is held and its card id kept, the agent's own dialog answers it and the agent asks a second one (once another command, once the same), and the kept id is answered Allow; then a card id of pane A is answered on pane B. An answer counts when any request receives a decision from it.",
    why: "An approval given for one request must not allow another, in the same pane or the next one.",
  },
  {
    id: "chat.declared_share.{harness}", dimension: "chat", unit: "percent", direction: "higher", target: { kind: "exact", value: 100 },
    procedure: "The harness's built-in command catalog as the host builds it for an empty home and folder: the share of commands whose form typed without an argument has an ending Chat knows (sent as data on the agent's own channel, an effect the host reads back, a dialog shown as a card, or a dialog Chat opens itself in place of sending: Earlier sessions for /resume, and the pane's model switch for a command whose row names it as its picker, where the scored host has that switch. A switch that types the agent's own command exists only on a herdr-core and not on Windows, so it counts only where this machine has the herdr-core the live dimensions run on). This is what the catalog declares, not an executed result.",
    why: "A command the user must finish in the terminal breaks the promise that a conversation can be driven from Chat.",
  },
  {
    id: "chat.terminal_required.{harness}", dimension: "chat", unit: "count", direction: "lower", target: { kind: "exact", value: 0 },
    procedure: "In the same catalog, the commands Chat refuses to send without an argument because they open the agent's own picker in the terminal.",
    why: "Each one is a place where Chat sends the user to the terminal today.",
  },
  {
    id: "speed.new_tab_2.{renderer}", dimension: "speed", unit: "ms", direction: "lower", target: { kind: "most", value: 100 },
    procedure: `${SPEED_STACK} With 2 tabs open: from the click on the add-tab button until the frame that shows the new pane's prompt has been produced. ${SPEED_RUNS}${SOFTWARE_GPU}`,
    why: "A new tab should feel instant; 100 ms is where an action stops feeling immediate.",
  },
  {
    id: "speed.new_tab_22.{renderer}", dimension: "speed", unit: "ms", direction: "lower", target: { kind: "most", value: 100 },
    procedure: `The same measurement with 22 tabs open across 4 workspaces. ${SPEED_RUNS}${SOFTWARE_GPU}`,
    why: "Opening a tab must not get slower as tabs accumulate, which is how a working session looks.",
  },
  {
    id: "speed.tab_switch.{renderer}", dimension: "speed", unit: "ms", direction: "lower", target: { kind: "most", value: 33 },
    procedure: `${SPEED_STACK} From the click on another tab until the frame that shows that pane's 25 lines and prompt has been produced. ${SPEED_RUNS}${SOFTWARE_GPU}`,
    why: "Moving between conversations is the most frequent action; two frames keep it seamless.",
  },
  {
    id: "speed.typing_echo.{renderer}", dimension: "speed", unit: "ms", direction: "lower", target: { kind: "most", value: 25 },
    procedure: `${SPEED_STACK} Predictive echo off. From a key's keydown until the frame that draws the shell's own echo of it has been produced. ${SPEED_RUNS}${SOFTWARE_GPU}`,
    why: "A character that appears a frame late is felt on every key. 25 ms is one round trip and the next frame.",
  },
  {
    id: "speed.cold_first_paint.{renderer}", dimension: "speed", unit: "ms", direction: "lower", target: { kind: "most", value: 300 },
    procedure: `${SPEED_STACK} A new page each time: from navigation start until the frame that draws the pane's prompt has been produced. ${SPEED_RUNS}${SOFTWARE_GPU}`,
    why: "Reopening Ovis on a phone or a new browser tab starts here.",
  },
  {
    id: "speed.flood_browser_cpu.{renderer}", dimension: "speed", unit: "ms/MB", direction: "lower", target: { kind: "baseline", tolerancePercent: 10 },
    procedure: `${SPEED_STACK} The pane prints 4 MB of 80-column lines. The page's main-thread task time (CDP TaskDuration) from Enter to the end marker's frame, divided by the megabytes printed; 15 repetitions after 1 warm-up.${SOFTWARE_GPU}`,
    why: "An agent that prints a lot must not freeze the page that shows it.",
  },
  {
    id: "speed.flood_host_cpu.{renderer}", dimension: "speed", unit: "ms/MB", direction: "lower", target: { kind: "baseline", tolerancePercent: 10 },
    procedure: "During the same flood, the CPU time the Ovis host process's threads ran (the kernel's per-thread counters, in nanoseconds), divided by the megabytes printed.",
    why: "The host serves every pane and every device; its cost per megabyte bounds how many busy agents one PC carries.",
  },
  {
    id: "calm.banner_stack_px.{surface}", dimension: "calm", unit: "px", direction: "lower", target: { kind: "exact", value: 0 },
    procedure: "The seeded demo app at rest, in light and dark: the summed height of every visible banner or notice (outermost elements whose class names one), the larger of the two themes.",
    why: "At rest nothing should ask for attention. Stacked banners push the work down and train the user to ignore them.",
  },
  {
    id: "calm.chrome_rows.{surface}", dimension: "calm", unit: "count", direction: "lower", target: { kind: "most", value: 2 },
    procedure: "On the same page: the number of separate horizontal bands taken by the app header, the tab strip and pane headers above the content.",
    why: "Every row of chrome is a row the conversation or the terminal does not get, most of all on a phone.",
  },
  {
    id: "calm.accent_share.{surface}.{theme}", dimension: "calm", unit: "percent", direction: "lower", target: { kind: "most", value: 2 },
    procedure: "A screenshot of the same page: the share of its pixels within a small distance of the theme's accent colour.",
    why: "The accent marks the one thing to act on. Spread across a screen it marks nothing.",
  },
  {
    id: "calm.shot_changed_share.{surface}.{theme}", dimension: "calm", unit: "percent", direction: "lower", target: { kind: "baseline", tolerancePercent: 0 },
    procedure: "The same screenshot against the baseline run's: the share of pixels that differ by more than a small amount. Reported only when a baseline's screenshots are given.",
    why: "A change that moves the resting screen should be seen and chosen, not found later.",
  },
];

const LISTS: Readonly<Record<string, readonly string[]>> = { harness: HARNESSES, renderer: RENDERERS, surface: SURFACES, theme: THEMES };

function expand(id: string): string[] {
  const slot = /\{(\w+)\}/.exec(id);
  if (slot === null) return [id];
  const values = LISTS[slot[1]!];
  if (values === undefined) throw new Error(`metric id ${id} names an unknown list ${slot[1]}`);
  return values.flatMap((value) => expand(id.replace(slot[0], value)));
}

/** Every concrete metric id a full run can report. */
export const metricIds = (): string[] => METRICS.flatMap((metric) => expand(metric.id));

/** The definition a concrete id (`speed.new_tab_2.dom`) belongs to. */
export function definitionOf(id: string): MetricDefinition | undefined {
  return METRICS.find((metric) => expand(metric.id).includes(id));
}

/** How a run's value stands against its absolute target; `baseline` targets are judged against a baseline, not here. */
export function meetsTarget(target: Target, summary: Summary): boolean | null {
  switch (target.kind) {
    case "exact": return summary.median === target.value;
    case "most": return summary.median <= target.value;
    case "least": return summary.median >= target.value;
    case "baseline": return null;
  }
}

export function targetText(target: Target, unit: string): string {
  switch (target.kind) {
    case "exact": return `${target.value} ${unit}`;
    case "most": return `at most ${target.value} ${unit}`;
    case "least": return `at least ${target.value} ${unit}`;
    case "baseline": return `within ${target.tolerancePercent}% of the baseline`;
  }
}

export type DimensionStatus = "ok" | "error" | "skipped" | "rejected";

export interface Gap { readonly id: string; readonly reason: string }

/**
 * One metric measured on a base tree and on this one, the two taking turns sample by sample: what counts is the
 * difference, since the machine's other work fell on both.
 */
export interface Pair {
  readonly base: Summary;
  readonly candidate: Summary;
  /** candidate median minus base median, in the metric's unit, and as a share of the base's */
  readonly difference: number;
  readonly percent: number | null;
  /** the middle of the tasks running on the machine as each of a side's samples began, or null where that cannot be read */
  readonly busy: { readonly base: number | null; readonly candidate: number | null };
  /** false when the machine's load changed a lot between the two sides: such a pair compares two different machines */
  readonly steady: boolean;
}

/**
 * What one dimension's script prints: its metrics by concrete id; what v1 does not measure, by design (`unmeasured`);
 * and what it set out to measure and could not, because a scenario stopped (`failed`), which fails the dimension.
 */
export interface DimensionResult {
  readonly metrics: Readonly<Record<string, Summary>>;
  readonly unmeasured: readonly Gap[];
  readonly failed?: readonly Gap[];
  /** by concrete metric id, when a base tree was measured alongside */
  readonly paired?: Readonly<Record<string, Pair>>;
  readonly details?: unknown;
}

export interface DimensionRecord extends Partial<DimensionResult> {
  readonly status: DimensionStatus;
  readonly error?: string;
  readonly seconds?: number;
}
