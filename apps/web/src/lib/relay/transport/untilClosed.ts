import type { RelaySocket } from "../channel.ts";

/**
 * `inner`, with `closed` told when its close comes and `sent` told of each send: a resume lane's first binary send is its
 * receipt, which makes its carrier provisional (DESIGN 2.5, client step 5).
 */
export function untilClosed(inner: RelaySocket, closed: () => void, sent?: (data: string | ArrayBuffer) => void): RelaySocket {
  let listener: RelaySocket["onclose"] = null;
  inner.onclose = (event) => { closed(); listener?.(event); };
  return {
    get binaryType() { return inner.binaryType; }, set binaryType(value) { inner.binaryType = value; },
    get readyState() { return inner.readyState; },
    get named() { return inner.named; },
    send: (data) => { inner.send(data); sent?.(data); }, close: (code, reason) => inner.close(code, reason),
    get onmessage() { return inner.onmessage; }, set onmessage(value) { inner.onmessage = value; },
    get onclose() { return listener; }, set onclose(value) { listener = value; },
    get onerror() { return inner.onerror; }, set onerror(value) { inner.onerror = value; },
  };
}
