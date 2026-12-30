import { expect, it } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { SSH_SETTLED } from "./machines-parts.ts";
import { type SshLink, SshPcError } from "./ssh-link.ts";
import { INSTALL, openSshPc, type SshPcAsk } from "./ssh-pc.ts";

const base64 = (value: object): string => Buffer.from(JSON.stringify(value)).toString("base64"), at = (n: number): string => `/home/me/.ovis/bridges/${n}.json`;
/** What a PC prints on which no Ovis runs: what the login shell says first, what one left that was killed, the bridge of another PC's older Ovis, and whether anything there would start one. */
const quiet = fc.record({
  greets: fc.array(fc.constantFrom("Welcome", "", "LIVE e30=", "launcher=systemd", "ovis-found", "Linux"), { maxLength: 4 }), system: fc.constantFrom("Linux", "Darwin"),
  left: fc.array(fc.record({ port: fc.integer({ min: 1, max: 65_535 }), pid: fc.nat(), socket_path: fc.constantFrom("/run/herdr/herdr.sock", "/run/herdr/sessions/work/herdr.sock") }), { maxLength: 3 }), bridged: fc.boolean(),
  herdr: fc.boolean(), launcher: fc.constantFrom("plugin", "plugin-legacy", "systemd", "launchd", null),
}).map(({ greets, system, left, bridged, herdr, launcher }) => ({ launcher, prints: [
  ...greets, "", "ovis-looks", system, ...left.map((one, n) => `BODY ${at(n)} ${base64(one)}`), ...bridged ? [`BODY ${at(9)} ${base64({ port: 7317, pid: 1, managed_remote: true })}`, `LIVE ${base64({ port: 7317, pid: 1, managed_remote: true })}`] : [],
  ...herdr ? ["herdr=1"] : [], ...launcher ? [`launcher=${launcher}`] : [], "ovis-found", "",
].join("\n") }));
/** Why it is not reached. Nothing is run there but the look at what is there. */
async function trouble(prints: string, ask: SshPcAsk, slot?: string): Promise<SshPcError["trouble"]> {
  let runs = 0;
  const link = { open: async () => {}, run: async () => { runs += 1; return prints; } } as unknown as SshLink;
  const error: unknown = await openSshPc(link, ask, slot).then(() => null, (error: unknown) => error);
  expect([error instanceof SshPcError, runs]).toEqual([true, 1]);
  return (error as SshPcError).trouble;
}

it("a PC over SSH that was reached before is asked again soon while its Ovis is away, however that was started and whatever it left there (#2071)", async () => {
  await fc.assert(fc.asyncProperty(quiet, fc.constantFrom("/run/herdr/herdr.sock", "/run/herdr/sessions/work/herdr.sock", "undefined"), async ({ prints, launcher }, slot) => {
    // of its own accord this PC only looks, and where somebody turns that one on it starts what it can
    for (const ask of launcher ? ["look"] as const : ["look", "start"] as const) {
      const { failure, command } = await trouble(prints, ask, slot);
      expect([failure, SSH_SETTLED.has(failure), command]).toEqual(["not_running", false, undefined]);
    }
    // on one that is being added there is no Ovis then, as far as anybody can tell
    if (!launcher) expect(await trouble(prints, "start")).toEqual({ failure: "no_ovis", command: INSTALL });
  }), { examples: [[{ launcher: null, prints: "\novis-looks\nLinux\novis-found\n" }, "/run/herdr/herdr.sock"]] });
});
