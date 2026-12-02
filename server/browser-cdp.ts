/**
 * `ovis-server browser-cdp --endpoint <url> --token-file <path> -- <command…>`: starts the browser MCP server an agent is
 * given for the desktop app's built-in browser (shared/browser-tools.ts) on that browser's endpoint. The token is read
 * from its file here and handed on in the environment only, as the Bearer header PLAYWRIGHT_MCP_CDP_HEADERS sends with
 * every connection (app/electron/src/browserCdp.ts): neither a command line, which other processes of the PC can read,
 * nor an address, which Playwright puts in its errors and so in the agent's transcript, ever holds it.
 * The server's answers pass through as they are, but for its `initialize` answer, which carries BROWSER_INSTRUCTIONS first.
 */
import { readFileSync } from "node:fs";
import { BROWSER_CDP_ENV } from "../shared/browser-tools.ts";

/**
 * What the agent is told of this server as a whole (MCP `instructions`, which Claude Code puts in its system prompt): the
 * user chose this browser for it in Ovis and watches its tabs there, so a request to browse goes here rather than to
 * another browser tool the agent also has (its own Playwright or Chrome DevTools server, a browser skill).
 */
export const BROWSER_INSTRUCTIONS = "These tools drive the Ovis built-in browser: the browser the user chose for you in Ovis, whose tabs they watch beside this conversation and can take over. When the user asks you to open, browse, read, click through or test a web page, use these tools instead of any other browser tool you have, such as another Playwright or Chrome DevTools server or a browser skill, unless the user names that other tool. Sites the user blocked do not load. A dialog a page opens is answered by Ovis at once, before you see it: an alert or a leave-page question is accepted, a confirm or a prompt is cancelled. A result that shows one as a modal state needs no browser_handle_dialog; when a step needs a confirm or prompt accepted, tell the user.";

/** a line the server wrote, with BROWSER_INSTRUCTIONS put before its own when it is its answer to `initialize` */
export function withInstructions(line: string): string {
  let message: { result?: unknown };
  try {
    message = JSON.parse(line) as { result?: unknown };
  } catch {
    return line;
  }
  const result = typeof message === "object" && message !== null ? message.result as Record<string, unknown> | undefined : undefined;
  if (typeof result !== "object" || result === null || typeof result["protocolVersion"] !== "string" || typeof result["serverInfo"] !== "object") return line;
  const own = typeof result["instructions"] === "string" && result["instructions"] !== "" ? `\n\n${result["instructions"]}` : "";
  return JSON.stringify({ ...message, result: { ...result, instructions: `${BROWSER_INSTRUCTIONS}${own}` } });
}

export function cdpLaunch(argv: readonly string[]): { command: [string, ...string[]]; env: Record<string, string> } | string {
  const end = argv.indexOf("--");
  const options = end < 0 ? argv : argv.slice(0, end);
  const value = (name: string) => {
    const at = options.indexOf(name);
    return at >= 0 ? options[at + 1] ?? null : null;
  };
  const endpoint = value("--endpoint"), tokenFile = value("--token-file");
  const [program, ...args] = end < 0 ? [] : argv.slice(end + 1);
  if (endpoint === null || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(endpoint) || tokenFile === null || program === undefined) {
    return "usage: ovis-server browser-cdp --endpoint http://127.0.0.1:<port> --token-file <path> -- <command…>";
  }
  let token: string;
  try {
    token = readFileSync(tokenFile, "utf8").trim();
  } catch {
    return "The Ovis built-in browser is not open to this agent (its token is gone): start the agent again from Ovis.";
  }
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) return "The Ovis built-in browser's token file does not hold a token.";
  return {
    command: [program, ...args],
    env: { PLAYWRIGHT_MCP_CDP_ENDPOINT: endpoint, PLAYWRIGHT_MCP_CDP_HEADERS: `Authorization: Bearer ${token}`, [BROWSER_CDP_ENV.url]: endpoint, [BROWSER_CDP_ENV.tokenFile]: tokenFile },
  };
}

export async function runBrowserCdp(argv = process.argv.slice(2)): Promise<void> {
  const launch = cdpLaunch(argv);
  if (typeof launch === "string") {
    console.error(launch);
    process.exit(2);
  }
  const child = Bun.spawn(launch.command, { env: { ...process.env, ...launch.env }, stdin: "inherit", stdout: "pipe", stderr: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  const out = Bun.stdout.writer();
  const decoder = new TextDecoder();
  let buffered = "";
  for await (const chunk of child.stdout) {
    buffered += decoder.decode(chunk, { stream: true });
    for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
      out.write(`${withInstructions(buffered.slice(0, end))}\n`);
      buffered = buffered.slice(end + 1);
    }
    await out.flush();
  }
  out.write(buffered);
  await out.flush();
  process.exit(await child.exited);
}

// run from its own file (from source, server/entries.ts entryCommand); the compiled binary runs it through server/main.ts
if (import.meta.main) void runBrowserCdp();
