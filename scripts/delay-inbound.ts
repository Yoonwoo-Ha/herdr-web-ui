/**
 * An init script (`context.addInitScript(delayInbound, ms)`): every message the page's sockets receive is handed on
 * `delay` ms late, in order, as over a relay or a slow link. It runs in the page, so it refers to nothing outside itself.
 */
export function delayInbound(delay: number): void {
  const Real = window.WebSocket;
  const late = new WeakMap<EventListenerOrEventListenerObject, EventListener>();
  const wrap = (listener: EventListenerOrEventListenerObject): EventListener => {
    let wrapped = late.get(listener);
    if (!wrapped) {
      wrapped = function (this: WebSocket, event: Event) {
        setTimeout(() => typeof listener === "function" ? listener.call(this, event) : listener.handleEvent(event), delay);
      };
      late.set(listener, wrapped);
    }
    return wrapped;
  };
  class Delayed extends Real {
    override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
      if (listener) super.addEventListener(type, type === "message" ? wrap(listener) : listener, options);
    }
    override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void {
      if (listener) super.removeEventListener(type, type === "message" ? late.get(listener) ?? listener : listener, options);
    }
    override set onmessage(listener: ((event: MessageEvent) => void) | null) {
      super.onmessage = listener ? wrap(listener as EventListener) as (event: MessageEvent) => void : null;
    }
    override get onmessage(): ((event: MessageEvent) => void) | null { return super.onmessage; }
  }
  window.WebSocket = Delayed;
}
