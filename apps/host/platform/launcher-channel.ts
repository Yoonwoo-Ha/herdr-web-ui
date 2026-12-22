/**
 * The channel to the Rust launcher (crates/ovis-launcher), imported first by the server: a loopback TCP
 * connection the launcher opened for this one start (OVIS_LAUNCHER_CHANNEL), proved with its token. It
 * stands in for the Node IPC channel apps/host/supervisor.ts gives, so the code that talks to "the supervisor"
 * (process.send, process.on("message"), process.on("disconnect")) runs the same under either: one JSON object
 * per line each way, `stop` arriving as SIGTERM (Windows has none to send), and a closed connection (the
 * launcher is gone) as `disconnect`.
 */
import { connect } from "node:net";

const address = process.env["OVIS_LAUNCHER_CHANNEL"];
const LAUNCHER_GONE_EXIT_MS = 30_000;
const token = process.env["OVIS_LAUNCHER_TOKEN"];

/** Whether the Rust launcher started this server: it then runs its own updater (apps/host/services/updates/launcher-updates.ts). */
export const LAUNCHED_BY_RUST = address !== undefined && token !== undefined && typeof process.send !== "function";

let endChannel: (() => Promise<void>) | undefined;
/**
 * For a server that ends after what it just said (start-refusal.ts): ends this side of the channel, and is done when the
 * launcher has closed its own. On Windows a process that ends resets its connections, and what the launcher had not
 * read by then is lost. A launcher of 0.5.19 or before never closes its side, so the caller waits only so long. Done at
 * once under any other launcher.
 */
export const readByLauncher = (): Promise<void> => endChannel?.() ?? Promise.resolve();

if (LAUNCHED_BY_RUST) {
  // nothing this server starts may reach the launcher's channel or its token
  delete process.env["OVIS_LAUNCHER_CHANNEL"];
  delete process.env["OVIS_LAUNCHER_TOKEN"];
  const at = address!.lastIndexOf(":");
  const socket = connect({ host: address!.slice(0, at), port: Number(address!.slice(at + 1)) });
  socket.setNoDelay(true);
  socket.setEncoding("utf8");
  socket.write(`${JSON.stringify({ type: "hello", token })}\n`);
  let buffered = "";
  let gone = false;
  socket.on("data", (chunk: string) => {
    buffered += chunk;
    for (let end = buffered.indexOf("\n"); end !== -1; end = buffered.indexOf("\n")) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      let message: unknown;
      try { message = JSON.parse(line); } catch { continue; }
      if ((message as { type?: unknown } | null)?.type === "stop") process.emit("SIGTERM", "SIGTERM");
      else process.emit("message", message, undefined);
    }
  });
  // an error is followed by close, which is what counts
  socket.on("error", () => {});
  // the server stops on `disconnect` once it listens (apps/host/index.ts); one the launcher left before then, or whose
  // stop never ends, must not run on with nothing to restart or stop it
  const endAnyway = () => { setTimeout(() => process.exit(1), LAUNCHER_GONE_EXIT_MS).unref(); };
  socket.on("close", () => {
    if (gone) return;
    gone = true;
    process.emit("disconnect");
    endAnyway();
  });
  endChannel = () => new Promise((read) => {
    if (gone) { read(); return; }
    gone = true;
    socket.once("close", () => read());
    socket.end();
    endAnyway();
  });
  // the callback Node takes last says the line left
  process.send = (message: unknown, ...rest: unknown[]): boolean => {
    const done = rest.find((given) => typeof given === "function") as ((error: Error | null) => void) | undefined;
    if (gone) { done?.(new Error("the launcher is gone")); return false; }
    socket.write(`${JSON.stringify(message)}\n`, (error) => done?.(error ?? null));
    return true;
  };
}
