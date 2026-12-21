import { createNativeClient, type NativeClient } from "./core.ts";
import { OvisError, assertKnownKeys } from "./errors.ts";
import { eventScope } from "./events.ts";
import { type MachineClient, type MachinesApi, createMachinesApi } from "./machine-client.ts";
import {
  type HttpTransportOptions,
  type OvisTransport,
  createHttpTransport,
} from "./transport.ts";

export interface OvisClientTransportOptions {
  readonly transport: OvisTransport;
}

export type OvisClientHttpOptions = HttpTransportOptions;

export type OvisClientOptions = OvisClientTransportOptions | OvisClientHttpOptions;

export interface OvisClient extends AsyncDisposable, Omit<NativeClient, "id"> {
  readonly transport: OvisTransport;
  readonly machines: MachinesApi;
  machine(id: string): MachineClient;
  close(): Promise<void>;
}

const TRANSPORT_OPTION_KEYS = ["transport"] as const;

/** Create a host client whose event streams close together. */
export function createOvisClient(options: OvisClientOptions): OvisClient {
  if (typeof options !== "object" || options === null) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_options",
      message: "createOvisClient requires an options object with either transport or url.",
    });
  }

  let transport: OvisTransport;
  if ("transport" in options) {
    assertKnownKeys(options as unknown as Record<string, unknown>, TRANSPORT_OPTION_KEYS, "createOvisClient");
    transport = options.transport;
  } else {
    transport = createHttpTransport(options);
  }

  const streams = eventScope();
  const machines = createMachinesApi({
    transport,
    trackEventStream: streams.track,
  });
  const { id: _localId, ...local } = createNativeClient({ transport }, "local", streams.track);
  const close = () => streams.close();

  return {
    transport,
    machines,
    machine: (id: string) => machines.get(id),
    ...local,
    close,
    [Symbol.asyncDispose]: close,
  };
}
