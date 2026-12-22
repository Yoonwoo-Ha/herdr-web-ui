import { createServer, type Socket } from "node:net";

/** One request as the bridge writes it to herdr's socket: one line of JSON on a connection of its own. */
export interface HerdrRequest {
  id: string; method: string;
  params: { keys?: string[]; text?: string; format?: string; source?: string; automatic?: boolean };
}

/**
 * A herdr at `path` for one test, with `HERDR_SOCKET` naming it. `onRequest` is all it knows of herdr: it gives a
 * result to `answer`, writes or ends `socket` itself, or does neither, which holds the call. The returned function
 * ends it, destroys the calls still held and puts `HERDR_SOCKET` back.
 */
export async function listenAsHerdr(path: string, onRequest: (request: HerdrRequest, answer: (result: unknown) => void, socket: Socket) => void): Promise<() => void> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let input = "";
    socket.on("data", (chunk) => {
      input += chunk.toString();
      if (!input.includes("\n")) return;
      const request = JSON.parse(input.split("\n")[0]!) as HerdrRequest;
      onRequest(request, (result) => socket.end(`${JSON.stringify({ id: request.id, result })}\n`), socket);
    });
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
  const previous = process.env["HERDR_SOCKET"];
  process.env["HERDR_SOCKET"] = path;
  return () => {
    if (previous === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = previous;
    for (const socket of sockets) socket.destroy();
    server.close();
  };
}
