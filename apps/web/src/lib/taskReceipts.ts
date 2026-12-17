import type { TaskReceipt } from "../../../../packages/protocol/session-turn.ts";

interface Wait {
  readonly pane: string;
  readonly settles: Set<(receipt: TaskReceipt | null) => void>;
}

/**
 * The sends of this page whose answer was lost with their connection, for as long as their caller waits for the PC's
 * word: each one's command key and pane, never its text. The next connection asks the PC what became of them
 * (task-lookup) instead of sending them again. Nothing is kept past that wait or across a reload: no caller is left
 * then to act on an answer, and the PC's own replay record is what keeps a retry from being sent twice.
 */
export class TaskReceipts {
  private readonly waiting = new Map<string, Wait>();

  /**
   * What the PC says became of the send `id` in `pane`, once it says more than that it has the request. null: it said
   * nothing within `ms` (0: not waited for at all).
   */
  answer(id: string, pane: string, ms: number): Promise<TaskReceipt | null> {
    if (ms <= 0) return Promise.resolve(null);
    return new Promise((resolve) => {
      const wait = this.waiting.get(id) ?? { pane, settles: new Set() };
      this.waiting.set(id, wait);
      const settle = (receipt: TaskReceipt | null): void => {
        clearTimeout(timer);
        wait.settles.delete(settle);
        if (wait.settles.size === 0 && this.waiting.get(id) === wait) this.waiting.delete(id);
        resolve(receipt);
      };
      const timer = setTimeout(() => settle(null), ms);
      wait.settles.add(settle);
    });
  }

  ask(lookup: (id: string, pane: string) => void): void {
    for (const [id, { pane }] of this.waiting) lookup(id, pane);
  }

  receive(frame: TaskReceipt): void {
    const wait = this.waiting.get(frame.request_id);
    // `sent`: the PC still works on the request, and tells this connection what comes of it
    if (wait?.pane !== frame.pane_id || frame.state === "sent") return;
    for (const settle of [...wait.settles]) settle(frame);
  }

  close(): void {
    for (const { settles } of [...this.waiting.values()]) for (const settle of [...settles]) settle(null);
  }
}
