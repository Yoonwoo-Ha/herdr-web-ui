import * as z from "zod/mini";
import { ask } from "./ask.ts";

/** How herdr-core is asked, nothing any more once `access` is taken, and what it calls a terminal whose address is known here. */
export interface Line { ask: (method: string, params?: object, access?: AbortSignal) => Promise<unknown>; placeOf: (address: string) => string }

/** Another machine that herdr-core reaches: a name can be given to another one, the id cannot. */
export interface Machine { name: string; id: string }

const Machines = z.object({ machines: z.array(z.object({ id: z.string(), name: z.string(), version: z.string(), keeps_running_after_logout: z.nullish(z.boolean()), logout_linger_user: z.nullish(z.string()) })) });
/** An older one takes a terminal by a name that may be another machine's by now. */
const OLDEST = "0.1.23";
/** So many seconds a program there may take. */
export const EXEC_SECONDS = 20;
/** So long what a program there says, or a file, may be on its way. */
const CARRY_MS = 30_000, CARRIES: ReadonlySet<string> = new Set(["machine.exec", "terminal.put"]);
type Placed = { address: string; parent?: string | null };

export const ownLine = (socket: string): Line => ({ ask: async (method, params, access) => { access?.throwIfAborted(); return await ask(socket, method, params); }, placeOf: (address) => address });

/**
 * The same as if the core were the one of that machine: only its terminals, by the addresses they have there, and its
 * documents. The core tells them by the machine's name (`lab/t3`), and takes them by its id, so nothing that is typed
 * reaches another machine that has the name by now.
 */
export function lineTo(socket: string, { name, id }: Machine): Line {
  const placeOf = (address: string): string => `${id}/${address}`;
  const local = (address: string): string | null => address.startsWith(`${name}/`) ? address.slice(name.length + 1) : null;
  const own = <T extends Placed>(terminal: T): T[] => {
    const address = local(terminal.address);
    return address === null ? [] : [{ ...terminal, address, parent: terminal.parent ? local(terminal.parent) : null }];
  };
  /** What is told of it, while it is there under this name. */
  const status = async () => {
    const machine = Machines.parse(await ask(socket, "machine.list")).machines.find((one) => one.id === id && one.name === name);
    if (!machine) throw new Error(`herdr-core has no machine ${name} any more`);
    if (Bun.semver.order(machine.version, OLDEST) < 0) throw new Error(`herdr-core ${machine.version} of ${name} is too old: ${OLDEST} or later is needed there`);
    return { version: machine.version, keeps_running_after_logout: machine.keeps_running_after_logout, logout_linger_user: machine.logout_linger_user };
  };
  return {
    placeOf,
    ask: async (method, params = {}, access) => {
      const now = await status();
      access?.throwIfAborted();
      if (method === "server.status") return now;
      const answer = await ask(socket, method, "terminal" in params ? { ...params, terminal: placeOf(String(params.terminal)) } : { ...params, on: id }, CARRIES.has(method) ? CARRY_MS : undefined) as { terminals?: Placed[]; address?: string };
      if (answer.terminals) {
        // told by the name alone, which it must have had all the while
        await status();
        return { ...answer, terminals: answer.terminals.flatMap(own) };
      }
      if (typeof answer.address !== "string") return answer;
      const [terminal] = own(answer as Placed);
      if (!terminal) throw new Error(`herdr-core answered of another machine than ${name}`);
      return terminal;
    },
  };
}
