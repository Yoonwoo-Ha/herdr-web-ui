import { agentPrompt, agentStart, paneSendKeys, paneSendText } from "../herdr/client.ts";
import { handOver, handOverHeld } from "../herdr/channel.ts";
import type { CoreAttachSession } from "../herdr-core/attach-session.ts";
import { lostAtHc } from "../herdr-core/core-wire-parts.ts";
import { coreConnection } from "../herdr-core/runtime.ts";
import type { WindowsControl } from "./windows-control.ts";
import type { InputLedger, Writer } from "./input-ledger.ts";

interface SendOptions { guard?: (() => boolean) | undefined; confirm?: (() => Promise<boolean>) | undefined; automatic?: boolean | undefined; direct?: boolean | undefined }

function guardWrite(writer: Writer, guard?: SendOptions["guard"]): SendOptions["guard"] {
  const stillCurrent = writer.kind === "ovis" ? writer.targetGuard?.stillCurrent : undefined;
  if (!stillCurrent) return guard;
  if (!guard) return stillCurrent;
  return () => stillCurrent() && guard();
}

/** Replayed on connect and after attach. A caller's dialog/owner check, unified target/foreground check, and final sync invariant must all pass. */
function confirmWrite(writer: Writer, check?: SendOptions["confirm"]): SendOptions["confirm"] {
  const target = writer.kind === "ovis" ? writer.targetGuard : undefined;
  const confirmTarget = target?.confirm;
  const stillCurrent = target?.stillCurrent;
  if (!confirmTarget && !stillCurrent) return check;
  return async () => {
    if (stillCurrent && !stillCurrent()) return false;
    if (check && !await check()) return false;
    if (confirmTarget && !await confirmTarget()) return false;
    // A dialog or foreground check can yield across a same-process thread/session switch.
    // Re-check the synchronous target invariant last before allowing the transport write.
    if (stillCurrent && !stillCurrent()) return false;
    return true;
  };
}

/** A single ledger owns all of its native writes, including direct terminal attachment. */
export class InputController {
  constructor(private readonly ledger: InputLedger) {}

  sendText(writer: Writer, paneId: string, text: string, options: SendOptions = {}): Promise<void> {
    return paneSendText(paneId, text, undefined, guardWrite(writer, options.guard), confirmWrite(writer, options.confirm), options.automatic, this.ledger.handOff(paneId, writer));
  }

  sendKeys(writer: Writer, paneId: string, keys: string[], options: SendOptions = {}): Promise<void> {
    return paneSendKeys(paneId, keys, undefined, guardWrite(writer, options.guard), confirmWrite(writer, options.confirm), options.automatic, this.ledger.handOff(paneId, writer), ...(options.direct ? [true] as const : []));
  }

  promptAgent(writer: Writer, paneId: string, text: string, guard?: () => boolean, confirm?: () => Promise<boolean>): Promise<void> {
    const check = confirmWrite(writer, confirm);
    const syncGuard = guardWrite(writer, guard);
    const hand = this.ledger.handOff(paneId, writer);
    return check ? agentPrompt(paneId, text, undefined, syncGuard, hand, check) : agentPrompt(paneId, text, undefined, syncGuard, hand);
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

  /** `confirm` runs once hc's connection is open, `atWrite` right as the line goes: what either throws keeps the line from going. */
  async terminalCommand(writer: Writer, paneId: string, text: string, idle: boolean, confirm: () => Promise<void>, atWrite: () => void): Promise<void> {
    const hand = this.ledger.handOff(paneId, writer);
    await handOverHeld(hand, begin => coreConnection().call("terminal.send", {
      terminal: paneId, text, ...(idle && { if: "idle" as const }),
    }, undefined, undefined, begin, confirm), lostAtHc, atWrite);
  }

  liveRequest(paneId: string, writer: Writer): boolean {
    return this.ledger.liveRequest(paneId, writer);
  }
}
