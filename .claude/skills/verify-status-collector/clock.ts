// Installed only in check.ts's process (the smoke test starts its own). No real timer fires.
export class Clock {
  now = 1000;
  private serial = 0;
  private timers = new Map<number, { at: number; call: () => void; period: number }>();

  install() {
    const add = (call: () => void, ms: number, period: number) => {
      this.timers.set(++this.serial, { call, at: this.now + ms, period });
      return this.serial;
    };
    const globals = { setTimeout, setInterval, clearTimeout, clearInterval };
    const now = Date.now;
    Object.assign(globalThis, {
      setTimeout: (call: () => void, ms: number) => add(call, ms, 0),
      setInterval: (call: () => void, ms: number) => add(call, ms, ms),
      clearTimeout: (id: number) => this.timers.delete(id),
      clearInterval: (id: number) => this.timers.delete(id),
    });
    Date.now = () => this.now;
    return () => { Object.assign(globalThis, globals); Date.now = now; };
  }

  next(intervals: number) {
    const first = [...this.timers].sort(([, a], [, b]) => a.at - b.at)[0];
    if (!first) return;
    const [id, timer] = first;
    if (timer.period && !intervals) return;
    return {
      label: `timer ${timer.period ? "backstop" : "timeout"} at ${timer.at}`,
      periodic: timer.period !== 0,
      run: () => {
        this.now = timer.at;
        if (timer.period) timer.at += timer.period;
        else this.timers.delete(id);
        timer.call();
      },
    };
  }
}
