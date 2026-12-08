/** Exclusive Web Locks for the simulated origin. Non-blocking slot requests see a held lock as null. */
export function sweepLocks() {
  const held = new Map<string, Promise<void>>();
  return { async request<T>(name: string, options: { ifAvailable?: true; signal?: AbortSignal } | (() => T), grant?: (lock: { name: string } | null) => T) {
    if (typeof options !== "function" && options.ifAvailable && held.has(name)) return grant?.(null);
    while (held.has(name)) await held.get(name);
    if (typeof options !== "function") options.signal?.throwIfAborted();
    const free = Promise.withResolvers<void>();
    held.set(name, free.promise);
    try { return await (typeof options === "function" ? options() : grant?.({ name })); }
    finally { held.delete(name); free.resolve(); }
  } };
}
