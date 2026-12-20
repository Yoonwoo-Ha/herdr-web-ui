import { createOvisClient, type OvisClient, type OvisClientHttpOptions } from "./index.ts";
import { FakeSocket } from "./socket.fixture.ts";

// Independent of the SDK registry. The CLI, MCP and SDK must all expose exactly these tools in read-only mode.
export const EXPECTED_PASSIVE_READ_ONLY_TOOLS = [
  "agents.harnesses",
  "agents.list",
  "agents.read",
  "browser.list",
  "browser.state",
  "files.search_conversation",
  "machines.list",
  "sessions.list",
  "sessions.read",
  "sessions.self",
  "terminals.list",
  "terminals.read",
  "workspaces.list",
  "workspaces.worktrees_list",
];

export function makeFakeClient(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  onClose?: () => void,
  options: OvisClientHttpOptions = { url: "http://127.0.0.1:17421" },
): OvisClient {
  const client = createOvisClient({
    ...options,
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return handler(url, init);
    }) as typeof fetch,
    WebSocketImpl: class ClosedSocket extends FakeSocket {
      constructor() { super(); this.close(); }
    },
  });
  if (!onClose) return client;
  const originalClose = client.close.bind(client);
  return {
    ...client,
    async close() {
      onClose();
      await originalClose();
    },
  };
}
