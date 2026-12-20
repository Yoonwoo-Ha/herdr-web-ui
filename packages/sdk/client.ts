import { OvisError, assertKnownKeys } from "./errors.ts";
import { eventScope } from "./events.ts";
import { type FapLink, type FapLinkMode, createFapLink } from "./fap-client.ts";
import { type MachineClient, type MachinesApi, createMachinesApi } from "./machine-client.ts";
import {
  type HttpTransportOptions,
  type OvisTransport,
  assertValidMachineId,
  createHttpTransport,
} from "./transport.ts";

export interface OvisClientTransportOptions {
  readonly transport: OvisTransport;
  readonly fapMode?: FapLinkMode | undefined;
}

export interface OvisClientHttpOptions extends HttpTransportOptions {
  readonly fapMode?: FapLinkMode | undefined;
}

export type OvisClientOptions = OvisClientTransportOptions | OvisClientHttpOptions;

export interface OvisClient extends AsyncDisposable, Omit<MachineClient, "id" | "fapLink"> {
  readonly transport: OvisTransport;
  readonly fapMode: FapLinkMode;
  readonly machines: MachinesApi;
  machine(id: string): MachineClient;
  fapLink(machineId?: string, mode?: FapLinkMode): FapLink;
  close(): Promise<void>;
}

const TRANSPORT_OPTION_KEYS = ["transport", "fapMode"] as const;

/** An omitted id or `local` is this host; an explicit empty id is invalid, as everywhere else in the SDK. */
function normalizeMachineKey(machineId?: string): string {
  if (machineId === undefined || machineId === "local") return "local";
  return assertValidMachineId(machineId);
}

function validateFapMode(mode?: FapLinkMode): FapLinkMode {
  if (mode === undefined) return "operate";
  if (mode !== "operate" && mode !== "read") {
    throw new OvisError({
      kind: "usage",
      code: "invalid_fap_mode",
      message: `Invalid fapMode "${String(mode)}": expected "operate" or "read".`,
    });
  }
  return mode;
}

/**
 * Creates a portable `@ovis/sdk` client targeting an Ovis host over HTTP/WebSocket or a custom `OvisTransport`.
 * Manages reusable FAP links per `(mode, machine)` target (never sharing operate and read links)
 * and tears down all active links and event streams on `close()` / `await using`.
 */
export function createOvisClient(options: OvisClientOptions): OvisClient {
  if (typeof options !== "object" || options === null) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_options",
      message: "createOvisClient requires an options object with either transport or url.",
    });
  }

  const defaultFapMode = validateFapMode(options.fapMode);

  let transport: OvisTransport;
  if ("transport" in options) {
    assertKnownKeys(options as unknown as Record<string, unknown>, TRANSPORT_OPTION_KEYS, "createOvisClient");
    transport = options.transport;
  } else {
    const { fapMode: _fapMode, ...httpOptions } = options;
    transport = createHttpTransport(httpOptions);
  }

  const links = new Map<string, FapLink>();
  const streams = eventScope();
  let closed = false;

  const getFapLink = (machineId?: string, requestedMode?: FapLinkMode): FapLink => {
    const mode = requestedMode === undefined ? defaultFapMode : validateFapMode(requestedMode);
    if (defaultFapMode === "read" && mode !== "read") {
      throw new OvisError({
        kind: "forbidden",
        code: "read_only",
        message: "Cannot open an operate FAP link on a client configured with fapMode: \"read\".",
      });
    }
    const machineKey = normalizeMachineKey(machineId);
    const key = `${mode}:${machineKey}`;
    const existing = links.get(key);
    if (existing !== undefined) return existing;
    const link = createFapLink(
      (path) => transport.openSocket(path),
      {
        ...(machineKey === "local" ? {} : { machineId: machineKey }),
        mode,
      },
    );
    if (closed) {
      void link.close();
      return link;
    }
    links.set(key, link);
    void link.ended.then(() => {
      if (links.get(key) === link) links.delete(key);
    });
    return link;
  };

  const closeFapLink = async (machineId?: string, requestedMode?: FapLinkMode): Promise<void> => {
    const machineKey = normalizeMachineKey(machineId);
    const modesToClose: readonly FapLinkMode[] =
      requestedMode === undefined ? ["operate", "read"] : [validateFapMode(requestedMode)];
    const toClose: FapLink[] = [];
    for (const mode of modesToClose) {
      const key = `${mode}:${machineKey}`;
      const existing = links.get(key);
      if (existing !== undefined) {
        links.delete(key);
        toClose.push(existing);
      }
    }
    if (toClose.length > 0) {
      await Promise.allSettled(toClose.map((link) => link.close()));
    }
  };

  const machines = createMachinesApi({
    transport,
    fapMode: defaultFapMode,
    getFapLink,
    closeFapLink,
    trackEventStream: streams.track,
  });
  const local = machines.get("local");

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    const linksToClose = [...links.values()];
    links.clear();
    await Promise.allSettled([
      ...linksToClose.map((link) => link.close()),
      streams.close(),
    ]);
  };

  return {
    transport,
    fapMode: defaultFapMode,
    machines,
    machine: (id: string) => machines.get(id),
    agents: local.agents,
    sessions: local.sessions,
    tasks: local.tasks,
    jobs: local.jobs,
    spawn: input => local.spawn(input),
    exec: options => local.exec(options),
    terminals: local.terminals,
    workspaces: local.workspaces,
    browser: local.browser,
    files: local.files,
    usage: local.usage,
    events: options => local.events(options),
    fapLink: (machineId?: string, mode?: FapLinkMode) => getFapLink(machineId, mode),
    close,
    [Symbol.asyncDispose]: close,
  };
}
