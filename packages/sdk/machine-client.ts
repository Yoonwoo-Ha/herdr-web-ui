import type { MachineRoster } from "../protocol/machines.ts";
import { type AgentsApi, createAgentsApi } from "./agents.ts";
import { OvisError, assertKnownKeys, toOvisError } from "./errors.ts";
import { type OvisEventStream, type OvisEventsOptions } from "./events.ts";
import type { FapLink, FapLinkMode } from "./fap-client.ts";
import { createNativeClient, type NativeClient } from "./core.ts";
import { type OvisTransport, assertValidMachineId, requestJson } from "./transport.ts";

export interface ListMachinesOptions {
  readonly verifySourceBoot?: string | undefined;
  readonly compact?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface FanoutOptions {
  readonly concurrency?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface FanoutFulfilled<T> {
  readonly id: string;
  readonly value: T;
}

export interface FanoutRejected {
  readonly id: string;
  readonly error: OvisError;
}

export interface FanoutSkipped {
  readonly id: string;
  readonly reason: string;
}

export interface FanoutResult<T> {
  readonly fulfilled: readonly FanoutFulfilled<T>[];
  readonly rejected: readonly FanoutRejected[];
  readonly skipped: readonly FanoutSkipped[];
}

export interface MachineClient extends NativeClient, AsyncDisposable {
  readonly id: string;
  readonly agents: AgentsApi;
  fapLink(mode?: FapLinkMode): FapLink;
  close(): Promise<void>;
}

export interface MachinesApi {
  list(options?: ListMachinesOptions): Promise<MachineRoster>;
  get(id: string): MachineClient;
  fanout<T>(
    ids: readonly string[],
    fn: (machine: MachineClient, id: string, signal: AbortSignal) => Promise<T>,
    options?: FanoutOptions,
  ): Promise<FanoutResult<T>>;
}

const LIST_KEYS = ["verifySourceBoot", "compact", "signal"] as const;
const FANOUT_KEYS = ["concurrency", "timeoutMs", "signal"] as const;
const DEFAULT_FANOUT_CONCURRENCY = 4;

export interface MachineClientFactoryDeps {
  readonly transport: OvisTransport;
  readonly getFapLink: (machineId?: string, mode?: FapLinkMode) => FapLink;
  readonly closeFapLink: (machineId?: string, mode?: FapLinkMode) => Promise<void>;
  readonly trackEventStream: (stream: OvisEventStream) => OvisEventStream;
}

/** Creates a machine-scoped client view sharing the parent transport and FAP link lifecycle. */
export function createMachineClient(id: string, deps: MachineClientFactoryDeps): MachineClient {
  const native = createNativeClient({ transport: deps.transport }, id);
  const scopeId = native.id === "local" ? undefined : native.id;
  const close = (): Promise<void> => deps.closeFapLink(scopeId);
  return {
    ...native,
    agents: createAgentsApi(() => deps.getFapLink(scopeId)),
    events(options?: OvisEventsOptions) {
      return deps.trackEventStream(native.events(options));
    },
    fapLink(mode?: FapLinkMode): FapLink {
      return deps.getFapLink(scopeId, mode);
    },
    close,
    [Symbol.asyncDispose]: close,
  };
}

/** Creates `MachinesApi` supporting listing, scoped clients, and bounded concurrent fanout. */
export function createMachinesApi(deps: MachineClientFactoryDeps): MachinesApi {
  const get = (id: string): MachineClient => createMachineClient(id, deps);

  return {
    list(options?: ListMachinesOptions): Promise<MachineRoster> {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, LIST_KEYS, "machines.list");
      }
      const query = new URLSearchParams();
      if (options?.verifySourceBoot !== undefined) {
        query.set("verify_source_boot", assertValidMachineId(options.verifySourceBoot));
      }
      if (options?.compact === true) query.set("compact", "1");
      const qs = query.toString();
      const path = qs.length > 0 ? `/api/machines?${qs}` : "/api/machines";
      const init: RequestInit = { method: "GET", ...(options?.signal !== undefined ? { signal: options.signal } : {}) };
      return requestJson<MachineRoster>(deps.transport, path, init);
    },
    get,
    async fanout<T>(
      ids: readonly string[],
      fn: (machine: MachineClient, id: string, signal: AbortSignal) => Promise<T>,
      options?: FanoutOptions,
    ): Promise<FanoutResult<T>> {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, FANOUT_KEYS, "machines.fanout");
      }
      const concurrency = options?.concurrency ?? DEFAULT_FANOUT_CONCURRENCY;
      if (!Number.isInteger(concurrency) || concurrency < 1) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_concurrency",
          message: `concurrency must be a positive integer (got ${String(concurrency)}).`,
        });
      }
      const timeoutMs = options?.timeoutMs;
      if (timeoutMs !== undefined && (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_timeout",
          message: `timeoutMs must be a positive finite number (got ${String(timeoutMs)}).`,
        });
      }

      const parentSignal = options?.signal;
      const fulfilled: FanoutFulfilled<T>[] = [];
      const rejected: FanoutRejected[] = [];
      const skipped: FanoutSkipped[] = [];

      let nextIndex = 0;

      const runOne = async (id: string): Promise<void> => {
        if (parentSignal?.aborted) {
          skipped.push({ id, reason: "aborted" });
          return;
        }
        let machine: MachineClient;
        try {
          machine = get(id);
        } catch (error) {
          rejected.push({ id, error: toOvisError(error, "usage", "invalid_machine_id") });
          return;
        }

        const controller = new AbortController();
        let timedOut = false;
        const onParentAbort = () => controller.abort(parentSignal?.reason);
        parentSignal?.addEventListener("abort", onParentAbort, { once: true });

        let timer: ReturnType<typeof setTimeout> | undefined;
        let timeoutPromise: Promise<never> | undefined;
        if (timeoutMs !== undefined) {
          timeoutPromise = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              const err = new OvisError({
                kind: "timeout",
                code: "fanout_timeout",
                message: `Operation on machine "${id}" timed out after ${timeoutMs}ms.`,
                retryable: true,
                details: { machineId: id, timeoutMs },
              });
              controller.abort(err);
              reject(err);
            }, timeoutMs);
          });
        }

        try {
          const work = fn(machine, id, controller.signal);
          const value = timeoutPromise !== undefined ? await Promise.race([work, timeoutPromise]) : await work;
          fulfilled.push({ id, value });
        } catch (error) {
          if (timedOut && !(error instanceof OvisError)) {
            rejected.push({
              id,
              error: new OvisError({
                kind: "timeout",
                code: "fanout_timeout",
                message: `Operation on machine "${id}" timed out after ${timeoutMs}ms.`,
                retryable: true,
                details: { machineId: id, timeoutMs },
                cause: error,
              }),
            });
          } else {
            rejected.push({ id, error: toOvisError(error) });
          }
        } finally {
          if (timer !== undefined) clearTimeout(timer);
          parentSignal?.removeEventListener("abort", onParentAbort);
        }
      };

      const workerCount = Math.min(concurrency, ids.length);
      const workers: Promise<void>[] = [];
      for (let w = 0; w < workerCount; w += 1) {
        workers.push(
          (async () => {
            while (nextIndex < ids.length) {
              const idx = nextIndex;
              nextIndex += 1;
              const id = ids[idx]!;
              if (parentSignal?.aborted) {
                skipped.push({ id, reason: "aborted" });
                continue;
              }
              await runOne(id);
            }
          })(),
        );
      }

      await Promise.all(workers);
      return { fulfilled, rejected, skipped };
    },
  };
}
