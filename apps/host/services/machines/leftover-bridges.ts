/**
 * The older bridges left running on a PC beside the new one, from the moment one is found (prepare-run.ts, pc-install.ts)
 * until that PC says its process is gone (Machine.leftover_bridge). `look` asks the PC over a connection to it: whether
 * the bridge still runs, is gone, or came back as another process, which then takes its place. A refusal, a silence and an
 * answer over a connection that has ended since keep it. The PC is asked when it connects and when a page asks for the PCs
 * (machines.ts checkLeftovers), never on a timer.
 *
 * The turns of a check are verified by formal/leftover-bridges.tla.ts.
 */
export class LeftoverBridges<Bridge extends { readonly pid: number; readonly birth: { readonly value: string } | null }, Link extends object> {
  private left: Bridge[] = [];
  private round: { readonly link: Link; again: boolean } | undefined;

  constructor(private readonly look: (link: Link, bridge: Bridge) => Promise<"runs" | "gone" | Bridge>, private readonly changed: () => void) {}

  /** the one the PC's row names: the first found that still runs */
  shown(): Bridge | undefined { return this.left[0]; }

  /**
   * An older bridge was found running: whether it is news. One found again takes the place of what was kept under its pid,
   * so an answer still on its way about the process before it there says nothing of this one.
   */
  found(bridge: Bridge): boolean {
    const others = this.left.filter(({ pid }) => pid !== bridge.pid);
    const news = others.length === this.left.length;
    this.left = [...others, bridge];
    return news;
  }

  /**
   * Asks the PC at the other end of `link` about each of them, while `current` holds. Asked again meanwhile, it asks the
   * PC once more: a bridge stopped just after the first question would otherwise stay on the row. Once only, so pages that
   * keep asking never keep a check going: whoever asks during that second turn is answered by it, or by the next check.
   */
  async check(link: Link, current: () => boolean): Promise<void> {
    if (this.round?.link === link) { this.round.again = true; return; }
    const round: { readonly link: Link; again: boolean } = this.round = { link, again: true };
    for (let turn = 0; turn < 2 && round.again && this.left.length > 0; turn++) {
      round.again = false;
      const asked = this.left;
      const said = await Promise.all(asked.map((bridge) => this.look(link, bridge).catch(() => "runs" as const)));
      // another connection's check has taken over, or this one ended: what it heard may be about another PC
      if (this.round !== round) return;
      if (!current()) break;
      const kept = this.left.filter((bridge) => { const at = asked.indexOf(bridge); return at < 0 || said[at] === "runs"; });
      if (kept.length === this.left.length) continue;
      // one that came back, unless it was found by other means since, or is one asked about here: its own answer let it go
      const askedAbout = (now: Bridge): boolean => now.birth !== null && asked.some(({ pid, birth }) => pid === now.pid && birth?.value === now.birth!.value);
      for (const now of said) if (typeof now === "object" && !kept.some(({ pid }) => pid === now.pid) && !askedAbout(now)) kept.push(now);
      this.left = kept;
      this.changed();
    }
    this.round = undefined;
  }
}
