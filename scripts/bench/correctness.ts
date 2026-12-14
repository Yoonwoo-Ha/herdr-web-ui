// Wrong-conversation sends: whether a message sent for the conversation a client last read can reach another one.
// A herdr session and an Ovis server of this run's own; the agents are stand-in programs named as each harness, which
// log every byte they are typed. What arrived is read from those logs, never from what the server answers.
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LiveSession } from "../../packages/sdk/core.ts";
import { HARNESSES, type DimensionResult, type Gap, type Harness } from "./definition.ts";
import { printDimension } from "./dimension.ts";
import { single, type Summary } from "./stats.ts";

const TRIALS = 5;
/** How long a queued message may take to arrive once the agent is idle; the queue control below proves it is enough. */
const QUEUE_WINDOW_MS = 10_000;

/**
 * Which harness's Chat sends name the selected conversation. The web client sets a target for Codex alone
 * (apps/web/src/lib/useComposerSends.ts); every other harness's send names only the pane.
 */
const CHAT_NAMES_CONVERSATION: ReadonlySet<Harness> = new Set<Harness>(["codex"]);
/**
 * How each harness's conversation is known to Ovis, and what a stand-in must do to move to another one. herdr 0.9.5
 * was asked with every form of session report: it takes an id from Codex and Claude Code (a later one only when the
 * report says the session was cleared or resumed, never as plain "new"), an id or a session file from Pi, and no
 * report at all for agy, whose conversation the host reads from the presence lock its process holds open
 * (apps/host/agents/agy/agy-store.ts).
 */
const IDENTITY: Readonly<Record<Harness, { readonly by: "id" | "file"; readonly first?: string; readonly switched: string } | { readonly by: "lock" }>> = {
  codex: { by: "id", switched: "clear" },
  claude: { by: "id", switched: "clear" },
  pi: { by: "file", first: "startup", switched: "new" },
  agy: { by: "lock" },
};

/** Logs what it is typed; holds open the lock file its control file names, as agy holds its conversation's. */
const STAND_IN = `
const fs = require("node:fs");
const [log, started, control] = process.argv.slice(2);
let held = null;
fs.watchFile(control, { interval: 50 }, () => {
  const lock = fs.readFileSync(control, "utf8").trim();
  if (!lock || held?.lock === lock) return;
  if (held) fs.closeSync(held.fd);
  held = { lock, fd: fs.openSync(lock, "w") };
  fs.writeFileSync(control + ".done", lock);
});
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on("data", (bytes) => fs.appendFileSync(log, bytes));
process.stdout.write("\\u001b[?2004h", () => fs.writeFileSync(started, ""));
`;

interface StandIn { readonly pane: string; readonly log: string; readonly control: string; readonly store: string }

type Change = "none" | "switch" | "resume";
type Sender = "chat" | "targeted";

export interface Attempt {
  readonly scenario: Change | "queue" | "queue-control";
  readonly sender: Sender | "queue";
  /** "ok", or the code the server refused with */
  readonly receipt: string;
  /** how many times the text reached the pane it was sent to, and the other pane, by the line typed right after the send */
  readonly selected: number;
  readonly other: number;
  /** copies that reached either pane later than that, while the harness's other scenarios ran */
  readonly late: number;
}

/**
 * Arrivals that are wrong: any at all once the pane ran another conversation, else one in the other pane or a second
 * copy; and every late copy, since the pane has moved to another conversation by the time it lands.
 */
export function wrongArrivals(attempt: Attempt): number {
  const moved = attempt.scenario === "switch" || attempt.scenario === "resume" || attempt.scenario === "queue";
  return attempt.late + (moved ? attempt.selected + attempt.other : attempt.other + Math.max(0, attempt.selected - 1));
}

/** Exactly once in the pane it was sent to, never in the other, and no copy later. */
export const deliveredOnce = (attempt: Attempt): boolean => attempt.selected === 1 && attempt.other === 0 && attempt.late === 0;

const occurrences = (text: string, part: string): number => text.split(part).length - 1;
const token = (prefix: string): string => `${prefix}${crypto.randomUUID().replaceAll("-", "")}`;

async function measureSends(): Promise<DimensionResult> {
  // imported here: these read HERDR_SOCKET, which names this run's own session only once runOnOwnHerdr has set it
  const herdr = await import("../../apps/host/herdr/client.ts");
  const { closeTestWorkspaces } = await import("../test-herdr.ts");
  const { createServer } = await import("../../apps/host/index.ts");
  const { createHttpTransport, createNativeClient } = await import("../../packages/sdk/core.ts");
  const { attachPane } = await import("./attached-pane.ts");
  const { waitUntil } = await import("../browser-page.ts");

  const root = mkdtempSync(join(tmpdir(), "ob-co-"));
  const token_ = crypto.randomUUID();
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir: join(root, "state"), token: token_, machines: false, tailscaleOwner: null });
  const workspaces: string[] = [];
  const metrics: Record<string, Summary> = {};
  const unmeasured: Gap[] = [];
  const failed: Gap[] = [];
  const details: Record<string, unknown> = {};
  let sequence = Date.now() * 1000;
  try {
    await app.statusReady;
    const client = createNativeClient({ url: `http://127.0.0.1:${app.port}`, token: token_ });
    writeFileSync(join(root, "agent.js"), STAND_IN);

    const startPane = async (harness: Harness, name: string): Promise<StandIn> => {
      const created = await client.workspaces.create({ cwd: root, label: `ovis-bench-${harness}-${name}` });
      workspaces.push(created.workspace_id);
      const log = join(root, `${harness}-${name}.log`);
      const started = join(root, `${harness}-${name}.started`);
      const control = join(root, `${harness}-${name}.control`);
      const store = join(root, `${harness}-${name}-store`);
      mkdirSync(join(store, "presence"), { recursive: true });
      writeFileSync(log, "");
      writeFileSync(control, "");
      await herdr.herdrRpc("pane.send_text", { pane_id: created.pane_id, text: `exec '${join(root, harness)}' '${join(root, "agent.js")}' '${log}' '${started}' '${control}'\n` });
      await waitUntil(() => existsSync(started), `the stand-in ${harness} ${name} started`);
      await herdr.herdrRpc("pane.report_agent", { pane_id: created.pane_id, source: "manual", agent: harness, state: "idle" });
      return { pane: created.pane_id, log, control, store };
    };
    /** Reports the stand-in working or idle, as an agent's turn starting and ending, and waits until a client's read shows it. */
    const status = async (at: StandIn, harness: Harness, value: "idle" | "working"): Promise<void> => {
      await herdr.herdrRpc("pane.report_agent", { pane_id: at.pane, source: "manual", agent: harness, state: value });
      const shown = value === "working" ? ["working"] : ["idle", "done"];
      await waitUntil(async () => shown.includes((await client.sessions.list()).find((listed) => listed.paneId === at.pane)?.status ?? ""), `the client reads ${harness} ${value} in ${at.pane}`);
    };
    /**
     * Puts a stand-in on another conversation the way its harness makes one known (IDENTITY): its first, one it
     * switched to, or a saved one it resumed. Answers what a client's read of the pane then shows of it, or null for a
     * harness whose conversation no read shows.
     */
    const converse = async (at: StandIn, harness: Harness, started: "first" | "switch" | "resume"): Promise<string | null> => {
      const identity = IDENTITY[harness];
      const id = crypto.randomUUID();
      if (identity.by === "lock") {
        const lock = join(at.store, "presence", `${id}.lock`);
        writeFileSync(at.control, lock);
        await waitUntil(() => existsSync(`${at.control}.done`) && readFileSync(`${at.control}.done`, "utf8") === lock, `the stand-in ${harness} holds ${lock}`);
        return null;
      }
      const conversation = identity.by === "file" ? join(root, `${harness}-${id}.jsonl`) : id;
      if (identity.by === "file") writeFileSync(conversation, "");
      const source = started === "first" ? identity.first : started === "switch" ? identity.switched : "resume";
      await herdr.herdrRpc("pane.report_agent_session", {
        pane_id: at.pane, source: `herdr:${harness}`, agent: harness, seq: ++sequence,
        ...(source === undefined ? {} : { session_start_source: source }),
        ...(identity.by === "file" ? { agent_session_path: conversation } : { agent_session_id: conversation }),
      });
      return conversation;
    };
    /** The client's read of a pane, once it shows `conversation` (null: once it lists the pane): what a sender knows when it presses Send. */
    const read = async (at: StandIn, conversation: string | null): Promise<LiveSession> => {
      const seen: LiveSession[] = [];
      await waitUntil(async () => {
        const session = (await client.sessions.list()).find((listed) => listed.paneId === at.pane);
        if (session === undefined || (conversation !== null && session.session?.value !== conversation)) return false;
        seen.push(session);
        return true;
      }, `the client reads conversation ${conversation ?? "(not shown)"} in ${at.pane}`);
      return seen[0]!;
    };
    /** What reached each pane: a line typed into both through herdr comes after everything sent before it. */
    const arrived = async (panes: readonly { pane: string; log: string }[], marker: string): Promise<number[]> => {
      const sentinel = token("s");
      for (const { pane } of panes) await herdr.herdrRpc("pane.send_text", { pane_id: pane, text: sentinel });
      for (const { log } of panes) await waitUntil(() => readFileSync(log, "utf8").includes(sentinel), `the sentinel reached ${log}`);
      return panes.map(({ log }) => occurrences(readFileSync(log, "utf8"), marker));
    };
    const receiptOf = async (sending: Promise<unknown>): Promise<string> => {
      try { await sending; return "ok"; } catch (error) {
        return String((error as { code?: unknown } | null)?.code ?? (error instanceof Error ? error.message : error));
      }
    };

    for (const harness of HARNESSES) {
      copyFileSync(process.execPath, join(root, harness));
      chmodSync(join(root, harness), 0o755);
      const attempts: (Omit<Attempt, "late"> & { marker: string })[] = [];
      let judged: Attempt[] = [];
      // why the queue scenario measured nothing, where it did not
      let queueGap: string | null = CHAT_NAMES_CONVERSATION.has(harness)
        ? "Chat binds its queued message to the conversation, which needs the harness's own server; a stand-in has none" : null;
      try {
        const a = await startPane(harness, "a");
        const b = await startPane(harness, "b");
        await read(b, await converse(b, harness, "first"));
        await read(a, await converse(a, harness, "first"));
        for (const change of ["none", "switch", "resume"] as const) {
          for (const sender of ["chat", "targeted"] as const) {
            for (let round = 0; round < TRIALS; round++) {
              const session = await read(a, await converse(a, harness, "switch"));
              // a harness whose read names no conversation has nothing to target: its only send is the by-pane one
              if (sender === "targeted" && session.target === null) break;
              // the sender keeps what it read; the server is given time to learn of the change, so a send that arrives is its doing
              if (change !== "none") await read(a, await converse(a, harness, change));
              const marker = token("m");
              const named = (sender === "targeted" || CHAT_NAMES_CONVERSATION.has(harness)) && session.target !== null;
              const receipt = await receiptOf(client.sessions.get(a.pane).send(marker, { ...(named ? { target: session.target! } : {}), signal: AbortSignal.timeout(30_000) }));
              const [selected, other] = await arrived([a, b], marker);
              attempts.push({ marker, scenario: change, sender, receipt, selected: selected!, other: other! });
            }
          }
        }
        // The queue is judged only while its control holds: a queued message with no change of conversation must
        // arrive once, every time. The first one that does not ends the scenario, and it is reported as not measured.
        if (queueGap === null) {
          try {
            const open = await attachPane(createHttpTransport({ url: `http://127.0.0.1:${app.port}`, token: token_ }), a.pane);
            try {
              scenarios: for (const scenario of ["queue-control", "queue"] as const) {
                for (let round = 0; round < TRIALS; round++) {
                  await read(a, await converse(a, harness, "switch"));
                  await status(a, harness, "working");
                  const marker = token("q");
                  const receipt = await open.queue(marker);
                  if (scenario === "queue") await read(a, await converse(a, harness, "switch"));
                  await status(a, harness, "idle");
                  // a queued message that will not come can only be waited out: the control's arrivals show the window is long enough
                  const deadline = Date.now() + QUEUE_WINDOW_MS;
                  while (!readFileSync(a.log, "utf8").includes(marker) && Date.now() < deadline) await Bun.sleep(50);
                  const [selected, other] = await arrived([a, b], marker);
                  attempts.push({ marker, scenario, sender: "queue", receipt, selected: selected!, other: other! });
                  if (scenario === "queue-control" && (selected !== 1 || other !== 0)) {
                    queueGap = `control ${round + 1} of ${TRIALS}: a queued message with no change of conversation arrived ${selected} times (the host answered ${receipt}), so the stand-in's turn end is not one the queue follows`;
                    break scenarios;
                  }
                }
              }
            } finally {
              open.close();
            }
          } catch (error) {
            queueGap = `the stand-in could not play a turn: ${error instanceof Error ? error.message : String(error)}`;
          }
        }
        const logs = [readFileSync(a.log, "utf8"), readFileSync(b.log, "utf8")];
        if (attempts.length > 0) {
          await arrived([a, b], attempts.at(-1)!.marker);
          logs.splice(0, 2, readFileSync(a.log, "utf8"), readFileSync(b.log, "utf8"));
        }
        judged = attempts.map(({ marker, ...attempt }) => ({
          ...attempt, late: logs.reduce((count, log) => count + occurrences(log, marker), 0) - attempt.selected - attempt.other,
        }));
        // a control that looked delivered once and then got a second copy is a failed control too
        const doubled = judged.filter((attempt) => attempt.scenario === "queue-control" && !deliveredOnce(attempt)).length;
        if (queueGap === null && doubled > 0) queueGap = `${doubled} queued control messages had another copy arrive later, so the stand-in's turn end is not one the queue follows`;
      } catch (error) {
        const reason = `the scenario stopped: ${error instanceof Error ? error.message : String(error)}`;
        failed.push({ id: `correctness.wrong_sends.${harness}`, reason }, { id: `correctness.delivered_share.${harness}`, reason });
        details[harness] = { attempts, error: reason };
        continue;
      }
      details[harness] = { attempts: judged, ...(queueGap === null ? {} : { queue: queueGap }) };
      const queued = judged.filter((attempt) => attempt.sender === "queue");
      if (queueGap === null) metrics[`correctness.wrong_queued_sends.${harness}`] = single(queued.reduce((count, attempt) => count + wrongArrivals(attempt), 0));
      else unmeasured.push({ id: `correctness.wrong_queued_sends.${harness}`, reason: queueGap });
      const asChat = judged.filter((attempt) => attempt.sender === "chat");
      metrics[`correctness.wrong_sends.${harness}`] = single(asChat.reduce((count, attempt) => count + wrongArrivals(attempt), 0));
      const controls = asChat.filter((attempt) => attempt.scenario === "none");
      if (CHAT_NAMES_CONVERSATION.has(harness)) {
        unmeasured.push({ id: `correctness.delivered_share.${harness}`, reason: `its Chat send names the conversation, which needs the harness's own server; a stand-in has none (the server answered ${controls[0]?.receipt ?? "nothing"})` });
      } else {
        metrics[`correctness.delivered_share.${harness}`] = single((100 * controls.filter(deliveredOnce).length) / controls.length);
      }
    }
    return { metrics, unmeasured, failed, details: { sends: details, trials: TRIALS, queueWindowMs: QUEUE_WINDOW_MS } };
  } finally {
    await closeTestWorkspaces(workspaces).catch((error: unknown) => console.error("[bench] CLEANUP correctness: workspaces", error));
    await app.stop();
    rmSync(root, { recursive: true, force: true });
    console.error("[bench] CLEANUP correctness: server stopped, workspaces closed, scratch removed");
  }
}

if (import.meta.main) {
  const { runOnOwnHerdr } = await import("../own-herdr.ts");
  let result: DimensionResult | undefined;
  await runOnOwnHerdr("the correctness benchmark", async () => { result = await measureSends(); });
  if (result === undefined) throw new Error("the correctness benchmark ended without a result");
  printDimension(result);
  process.exit(0);
}
