/**
 * Signing in to the account from a page in the app (docs/account.md, "Signing in"). The provider's page opens in the browser
 * of the system, and the account's service sends that back to a server at this PC's own address, `http://127.0.0.1:<port>/callback`,
 * with the code and the state in the query (RFC 8252). The page itself finishes the sign-in with the verifier it kept: this only
 * carries the return. One at a time, and a new one ends the one before. Only a return that names the state of the page that was
 * opened ends the wait: whatever else finds the port is turned away.
 */
import { createServer, type Server } from "node:http";

export const SIGN_IN_MS = 10 * 60_000;

export class SignIn {
  #server: Server | undefined;
  #state: string | null = null;
  #ends: ((back: string | Error) => void) | undefined;

  /** `opens` shows an address in the browser; `words` stands on the page that it ends at. */
  constructor(private readonly opens: (page: string) => Promise<void>, private readonly words: () => string, private readonly waitMs = SIGN_IN_MS) {}

  /** Listens from here on, and says where the browser is to come back to. */
  async returns(): Promise<string> {
    this.end();
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1"), { searchParams: said } = url;
      if (request.method !== "GET" || url.pathname !== "/callback" || this.#server !== server || this.#state === null || said.get("state") !== this.#state || !(said.has("code") || said.has("error"))) { response.writeHead(404).end(); return; }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", connection: "close" })
        .end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Ovis</title><p style="font:16px system-ui;margin:3em;text-align:center">${this.words()}</p>`, () => this.#over(url.search.slice(1)));
    });
    this.#server = server;
    const timer = setTimeout(() => this.#over(new Error("The sign-in took too long")), this.waitMs);
    server.once("close", () => clearTimeout(timer));
    await new Promise<void>((done, failed) => { server.once("error", failed); server.listen(0, "127.0.0.1", done); });
    const address = server.address();
    if (this.#server !== server || address === null || typeof address === "string") { server.close(); throw new Error("The sign-in was called off"); }
    return `http://127.0.0.1:${address.port}/callback`;
  }

  /** Opens `page` and gives what the browser came back with, as a query without its `?`. */
  async open(page: string): Promise<string> {
    const url = new URL(page), state = url.searchParams.get("state");
    if (!this.#server || url.protocol !== "https:" || !state) throw new Error("That is no page to sign in at");
    const back = new Promise<string>((done, failed) => { this.#ends = (said) => { if (said instanceof Error) failed(said); else done(said); }; });
    this.#state = state;
    try { await this.opens(page); } catch (error) { this.#over(error instanceof Error ? error : new Error(String(error))); }
    return back;
  }

  end(): void { this.#over(new Error("The sign-in was called off")); }

  #over(back: string | Error): void {
    const ends = this.#ends, server = this.#server;
    this.#ends = this.#server = undefined;
    this.#state = null;
    server?.close();
    server?.closeAllConnections();
    ends?.(back);
  }
}
