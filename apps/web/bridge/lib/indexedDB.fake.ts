type Row = { server_id: string };

export interface FakeIndexedDB {
  readonly factory: { open(name: string, version: number): unknown };
  rows(store: string): Map<string, unknown>;
  version(): number;
}

export function fakeIndexedDB(): FakeIndexedDB {
  const later = (run: () => void): void => { queueMicrotask(run); };
  // one database per name, each with its own stores and version, as IndexedDB keeps them
  const databases = new Map<string, ReturnType<typeof database>>();
  const database = () => {
    const stores = new Map<string, Map<string, unknown>>();
    const state = { version: 0 };
    // readwrite transactions of one database run one after another, as IndexedDB runs overlapping ones
    let lastWrite: Promise<void> = Promise.resolve();

    const transaction = (_names?: unknown, mode?: string) => {
      let pending = 0;
      let finished = false;
      const ready = mode === "readwrite" ? lastWrite : Promise.resolve();
      let written = (): void => {};
      if (mode === "readwrite") lastWrite = new Promise<void>((resolve) => { written = resolve; });
      const tx: { oncomplete: (() => void) | null; onabort: (() => void) | null; error: null; objectStore(name: string): unknown } = {
        oncomplete: null, onabort: null, error: null,
        objectStore(name: string) {
          const rows = stores.get(name);
          if (!rows) throw new DOMException(`no object store ${name}`, "NotFoundError");
          const request = <T>(answer: () => T) => {
            const req: { result?: T; onsuccess: (() => void) | null } = { onsuccess: null };
            pending += 1;
            void ready.then(() => later(() => { req.result = answer(); req.onsuccess?.(); pending -= 1; settle(); }));
            return req;
          };
          return {
            get: (key: string) => request(() => (rows.has(key) ? structuredClone(rows.get(key)) : undefined)),
            getAll: () => request(() => [...rows.values()].map((row) => structuredClone(row))),
            put: (value: Row, key?: string) => request(() => { const id = key ?? value.server_id; rows.set(id, structuredClone(value)); return id; }),
            delete: (key: string) => request(() => { rows.delete(key); return undefined; }),
            clear: () => request(() => { rows.clear(); return undefined; }),
          };
        },
      };
      const settle = (): void => {
        void ready.then(() => later(() => {
          if (pending !== 0 || finished) return;
          finished = true;
          tx.oncomplete?.();
          written();
        }));
      };
      settle();
      return tx;
    };

    const db = {
      objectStoreNames: { contains: (name: string) => stores.has(name) },
      createObjectStore: (name: string) => { stores.set(name, new Map()); },
      transaction,
      close: () => undefined,
    };
    return { db, stores, state };
  };
  const named = (name: string) => { let found = databases.get(name); if (!found) databases.set(name, found = database()); return found; };
  // what `version` reads: the pairings' database (apps/web/bridge/lib/relay/device.ts), the one whose upgrades the tests check
  const PAIRINGS = "ovis-relay";

  return {
    factory: {
      open(name: string, version: number) {
        const { db, state } = named(name);
        const request: { result?: typeof db; error: null; onupgradeneeded: (() => void) | null; onsuccess: (() => void) | null; onerror: (() => void) | null } = { error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
        later(() => {
          request.result = db;
          if (version > state.version) {
            state.version = version;
            request.onupgradeneeded?.();
          }
          request.onsuccess?.();
        });
        return request;
      },
    },
    // a store by its name, in whichever database holds it (the names do not repeat across this app's databases)
    rows: (store) => [...databases.values()].find((found) => found.stores.has(store))?.stores.get(store) ?? new Map(),
    version: () => databases.get(PAIRINGS)?.state.version ?? 0,
  };
}
