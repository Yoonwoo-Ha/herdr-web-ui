/** The browser channel registers and releases one listener per socket event. */
export class SocketListeners<T = unknown> {
  protected readonly listeners = new Map<string, ((event: T) => void)[]>();

  addEventListener(type: string, listener: (event: T) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  removeEventListener(type: string, listener: (event: T) => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(current => current !== listener));
  }
}
