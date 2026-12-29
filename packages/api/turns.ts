/** One thing at a time in each pane: whoever types there, an answer, a message or a person at the terminal, waits for its turn. */
export class Turns {
  #last = new Map<string, Promise<void>>();

  /** Whether somebody has the turn there now. */
  isTaken(pane: string): boolean { return this.#last.has(pane); }

  async take<T>(pane: string, act: () => Promise<T>): Promise<T> {
    const before = this.#last.get(pane);
    const { promise: mine, resolve: done } = Promise.withResolvers<void>();
    this.#last.set(pane, mine);
    await before;
    try { return await act(); } finally {
      done();
      if (this.#last.get(pane) === mine) this.#last.delete(pane);
    }
  }
}
