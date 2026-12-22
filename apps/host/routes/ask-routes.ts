/**
 * The questions a project's Collie asks its person (packages/protocol/ask.ts): the Collie asks and withdraws from its own
 * pane, a person's page answers. On this PC only. No other agent asks this way: one that nobody called as a Collie has a
 * person who reads its replies.
 */
import { ASK_AGENTS, ASK_REFUSALS, ASKS_PATH, askFault, type Ask, type AskChoice } from "../../../packages/protocol/ask.ts";
import { boundConversation } from "../../../packages/protocol/live-session.ts";
import { TASK_AGENTS, type TaskAgent } from "../../../packages/protocol/native-task.ts";
import { AskError, agentOf, askRoster, askTarget, type AskTarget } from "../core/index.ts";
import { badRequest, isJsonObject, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { fromSdk } from "./delegation-routes.ts";
import { NO_ROUTE, stillDrives, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const answer = (body: unknown, status = 200) => jsonResponse(body, status, { "cache-control": "no-store" });
const denied = () => answer({ error: { code: "ask_access", message: "Drive this PC directly to use its questions." } }, 403);
const refused = (code: keyof typeof ASK_REFUSALS) => new AskError(code, ASK_REFUSALS[code]);
/** What each change takes; none for a word that is no change. */
const fieldsOf = (action: string): readonly string[] | undefined => action === "create" ? ["from", "key", "question", "why", "choices"]
  : action === "answer" ? ["id", "rev", "choice"] : action === "send" ? ["id", "rev", "target"] : action === "withdraw" ? ["id", "by"] : undefined;

export async function askRoutes(route: RouteRequest): Promise<RouteAnswer> {
  const { pathname, request, url, ctx } = route;
  const { asks } = ctx.services.core;
  if (pathname !== ASKS_PATH && !pathname.startsWith(ASKS_PATH + "/")) return NO_ROUTE;
  const action = pathname === ASKS_PATH ? null : pathname.slice(ASKS_PATH.length + 1);
  const fields = action === null ? [] : fieldsOf(action);
  if (!fields) return NO_ROUTE;
  setRequestRoute(pathname);
  if (route.readOnly || route.bridgeAuthorized || ctx.peer.kind === "channel" || !stillDrives(route)) return denied();
  try {
    if (action === null) {
      if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
      const [id, from] = [url.searchParams.get("id"), url.searchParams.get("from")];
      return answer({ asks: asks.list().filter(ask => (id === null || ask.id === id) && (from === null || ask.from === from)) });
    }
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const body: unknown = await request.json().catch(() => null);
    if (!isJsonObject(body) || !Object.keys(body).every(key => fields.includes(key))) return badRequest("invalid_ask", `Pass only ${fields.join(", ")}.`);
    return answer(await change(route, asks, action, body), action === "create" ? 201 : 200);
  } catch (error) {
    if (!(error instanceof AskError)) return answer({ error: { code: "ask_unavailable", message: "The question could not be saved. Nothing was sent." } }, 503);
    return answer({ error: { code: error.code, message: error.message }, ...(error.ask && { ask: error.ask }) }, error.status);
  }
}

type Asks = RouteRequest["ctx"]["services"]["core"]["asks"];

async function change(route: RouteRequest, asks: Asks, action: string, body: Record<string, unknown>): Promise<Ask> {
  const { passiveSnapshot } = route.ctx.services.core;
  const invalid = (message: string) => new AskError("invalid_ask", message, 400);
  const allowed = () => { if (!stillDrives(route)) throw new AskError("ask_access", "This caller can no longer drive this PC.", 403); };
  if (action === "create") {
    const { from, key, question, why, choices } = body;
    if (!text(from) || !text(key) || key.length > 128) throw invalid("Pass your own pane as from, and a key.");
    const fault = askFault({ question, why, choices });
    if (fault) throw invalid(fault);
    const snapshot = await passiveSnapshot();
    if (!snapshot.collies?.includes(from)) throw refused("ask_collie_only");
    if (ASK_AGENTS[agentOf(snapshot, from) ?? ""] === "refused") throw refused("ask_agent_unsupported");
    const target = await askTarget(snapshot, from);
    if (!snapshot.herdr_lifetime || !target || !TASK_AGENTS.some(agent => agent === target.agent)) throw refused("ask_target_required");
    allowed();
    return asks.create(route.loginOwner ?? "local", { from, key, question: question as string, why: why as string | undefined, choices: choices as AskChoice[] },
      { ...target, lifetime: snapshot.herdr_lifetime, agent: target.agent as TaskAgent });
  }
  const { id, rev, choice, by, target: shown } = body;
  if (!text(id)) throw invalid("Pass the question's id.");
  const agentCaller = fromSdk(route);
  if (action === "withdraw") {
    if (agentCaller && !text(by)) throw invalid("Pass your own pane as by.");
    const terminal = by === undefined ? undefined : (await passiveSnapshot()).panes.find(row => row.pane_id === by)?.terminal_id ?? "";
    allowed();
    return asks.withdraw(id, terminal);
  }
  // advisory, as intended: the header is what a caller says of itself, so this keeps honest agents apart and proves nothing
  if (agentCaller) throw new AskError("ask_person_only", "Only a person answers, on the card in Chat.", 403);
  if (!Number.isSafeInteger(rev) || (action === "answer" && !Number.isSafeInteger(choice))) throw invalid("Pass the rev shown and an answer.");
  const page = shown === undefined ? undefined : named(shown);
  if (page === null) throw invalid("Pass the target of the conversation you show.");
  const target = await conversationNow(route, asks, id);
  allowed();
  const device = route.pairedDevice ?? route.relayPeer;
  const person = { device: device?.id ?? null, label: device?.label, grant: route.permissions.terminalGrant(false) };
  return action === "answer" ? asks.answer({ id, rev: rev as number, choice: choice as number }, target, person) : asks.resend(id, rev as number, target, person, page);
}

/** The conversation a page shows, by the target it holds for its own sends there; null for what is none. */
function named(target: unknown): string | null {
  try { return boundConversation(target as string); } catch { return null; }
}

/** The conversation the asking terminal shows now: null when it cannot be verified, undefined when the roster has no such terminal. */
async function conversationNow({ ctx }: RouteRequest, asks: Asks, id: string): Promise<AskTarget | null | undefined> {
  const snapshot = await ctx.services.core.passiveSnapshot();
  const paneId = asks.paneOf(id, askRoster(snapshot));
  return paneId === undefined ? undefined : askTarget(snapshot, paneId).catch(() => null);
}
