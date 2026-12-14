import { agentPrompt, agentStart, paneSendKeys, paneSendText } from "../herdr/client.ts";
import { handOver, handOverHeld } from "../herdr/channel.ts";
import type { CoreAttachSession } from "../herdr-core/attach-session.ts";
import { lostAtHc } from "../herdr-core/core-wire-parts.ts";
import { coreConnection } from "../herdr-core/runtime.ts";
import type { WindowsControl } from "./windows-control.ts";
import type { InputLedger, Writer } from "./input-ledger.ts";

interface SendOptions { guard?: (() => boolean) | undefined; confirm?: (() => Promise<boolean>) | undefined; automatic?: boolean | undefined }

/** Replayed on connect and after attach. A caller's dialog or owner check must pass as well. */
function confirmWrite(writer: Writer, check?: SendOptions["confirm"]): SendOptions["confirm"] {
  const foreground = writer.kind === "ovis" ? writer.confirmForeground : undefined;
  if (!foreground) return check;
  if (!check) return foreground;
  // A dialog read can yield while another process takes the terminal. Check the foreground last.
  return async () => await check() && foreground();
}

/** A single ledger owns all of its native writes, including direct terminal attachment. */
export class InputController {
  constructor(private readonly ledger: InputLedger) {}

  sendText(writer: Writer, paneId: string, text: string, options: SendOptions = {}): Promise<void> {
    return paneSendText(paneId, text, undefined, options.guard, confirmWrite(writer, options.confirm), options.automatic, this.ledger.handOff(paneId, writer));
  }

  sendKeys(writer: Writer, paneId: string, keys: string[], options: SendOptions = {}): Promise<void> {
    return paneSendKeys(paneId, keys, undefined, options.guard, confirmWrite(writer, options.confirm), options.automatic, this.ledger.handOff(paneId, writer));
  }

  promptAgent(writer: Writer, paneId: string, text: string, guard?: () => boolean, confirm?: () => Promise<boolean>): Promise<void> {
    const check = confirmWrite(writer, confirm);
    const hand = this.ledger.handOff(paneId, writer);
    return check ? agentPrompt(paneId, text, undefined, guard, hand, check) : agentPrompt(paneId, text, undefined, guard, hand);
  }

  /** herdr's agent.start, whose launch line is typed into the pane's shell (on herdr-core by the adapter's own typing). */
  startAgent(writer: Writer, options: Parameters<typeof agentStart>[0], socketPath?: string, guard?: () => boolean): ReturnType<typeof agentStart> {
    return agentStart(options, socketPath, this.ledger.handOff(options.paneId, writer), guard);
  }

  /** Preserve synchronous backpressure on attached terminals. A refused write is never buffered for a new connection. */
  attached(writer: Writer, paneId: string, process: { write(data: string): boolean }, data: string): boolean {
    const hand = this.ledger.handOff(paneId, writer);
    return handOver(hand, () => process.write(data));
  }

  typeLiteral(writer: Writer, paneId: string, session: CoreAttachSession, data: string): boolean {
    const hand = this.ledger.handOff(paneId, writer);
    return session.typeLiterally(data, hand);
  }

  coreInput(writer: Writer, paneId: string, session: CoreAttachSession, data: string, automatic?: boolean): boolean {
    const hand = this.ledger.handOff(paneId, writer);
    return session.write(data, automatic, hand);
  }

  windowsInput(writer: Writer, paneId: string, session: WindowsControl, data: string): boolean {
    const hand = this.ledger.handOff(paneId, writer);
    return session.write(data, hand);
  }

  async terminalCommand(writer: Writer, paneId: string, text: string, idle: boolean): Promise<void> {
    const hand = this.ledger.handOff(paneId, writer);
    await handOverHeld(hand, begin => coreConnection().call("terminal.send", {
      terminal: paneId, text, ...(idle && { if: "idle" as const }),
    }, undefined, undefined, begin), lostAtHc);
  }

  liveRequest(paneId: string, writer: Writer): boolean {
    return this.ledger.liveRequest(paneId, writer);
  }
}
