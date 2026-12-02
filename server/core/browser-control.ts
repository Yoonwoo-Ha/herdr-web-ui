/**
 * The `/ws` frames of taking an agent's tab of the browser this PC runs for its agents (server/browser-host/host.ts,
 * control.ts). A device that only watches (here, or through another PC's bridge, which watches for it), a connection in
 * observe mode, and whoever the open LAN or Portal let in are refused, as they are for a terminal. Every connection hears who holds a
 * tab whenever that changes. A connection to another PC never reaches here: socket.ts relays its frames there.
 */
import { parseBrowserInput } from "../../shared/browser-input.ts";
import type { ServerBrowser } from "../browser-host/host.ts";
import { type Client, connectionOf, send } from "./connections.ts";
import type { FrameHandlers } from "./socket.ts";

const TAB = /^[A-Za-z0-9_-]{1,64}$/;

export function createBrowserControl(browser: ServerBrowser | null, clients: Set<Client>) {
  browser?.onHeld((tab, holder) => {
    for (const client of clients) if (!client.data.relay) send(client, { type: "browser-control", tab, holder: holder === null ? null : holder === client ? "you" : "other" });
  });
  browser?.onChooser((tab, holder, chooser) => {
    if (clients.has(holder as Client)) send(holder as Client, { type: "browser-file-chooser", tab, ticket: chooser.ticket, multiple: chooser.multiple });
  });
  const allowed = (client: Client, tab: unknown): tab is string => {
    if (browser !== null && typeof tab === "string" && TAB.test(tab) && client.data.readOnly !== true && connectionOf(client).mode === "interact" && !connectionOf(client).closing
      && client.data.open !== true && client.data.recheckMs === undefined) return true;
    send(client, { type: "error", code: "browser_refused", message: "This connection cannot take the agents' browser tabs" });
    return false;
  };
  const frames: Pick<FrameHandlers, "browser-control" | "browser-input"> = {
    "browser-control": async (client, message) => {
      // giving back only ever lets go of what this connection holds: also one that went to observe mode since
      if (message.action === "give" && browser !== null && typeof message.tab === "string") return browser.give(message.tab, client);
      if (!allowed(client, message.tab)) return;
      const taken = await browser!.take(message.tab, client);
      if (taken === null) send(client, { type: "error", code: "browser_tab_gone", message: "That tab is no longer open" });
      else if (!taken) send(client, { type: "error", code: "browser_busy", message: "Someone else has taken control of that tab" });
    },
    "browser-input": async (client, message) => {
      if (!allowed(client, message.tab)) return;
      const input = parseBrowserInput(message.input);
      if (input === null) {
        send(client, { type: "error", code: "invalid_browser_input", message: "That input is not one the browser takes" });
        return;
      }
      try {
        const done = await browser!.input(message.tab, client, input);
        if (done === false) send(client, { type: "error", code: "browser_not_held", message: "Take control of that tab first" });
        else if (done.copied !== undefined) send(client, { type: "browser-copied", tab: message.tab, text: done.copied });
      } catch (error) {
        send(client, { type: "error", code: "browser_input_failed", message: error instanceof Error ? error.message : String(error) });
      }
    },
  };
  return { frames, leave: (client: Client) => void browser?.leave(client) };
}
