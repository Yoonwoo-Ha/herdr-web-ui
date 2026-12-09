import { rmSync } from "node:fs";
import { join } from "node:path";
import { coreConnection, coreEnvironmentSettled } from "./herdr-core/runtime.ts";

/**
 * Ovis 0.5.16 and older ran an agent another agent called under an ACP keeper (crates/acp-keeper, since removed): in a
 * terminal of this PC's herdr-core labelled `ovis.acp` with the keeper's ROOT `<state>/acp/<id>`. A keeper outlives
 * the server that started it, and no server re-attaches to one now. Each keeper this state folder started is ended
 * (its terminal killed: the keeper ends its agent's process group and scope), then the folders the removed agent tools
 * kept. A terminal another state folder's keeper runs in is left alone.
 */
export async function endLeftoverAcpKeepers(stateDir: string): Promise<number> {
  const dir = join(stateDir, "acp");
  await coreEnvironmentSettled();
  const { terminals } = await coreConnection().call("terminal.list", {});
  let ended = 0;
  for (const terminal of terminals) {
    const id = terminal.labels["ovis.acp"];
    if (id === undefined || !/^[a-f0-9]{12}$/.test(id) || terminal.argv[1] !== join(dir, id)) continue;
    await coreConnection().call("terminal.kill", { terminal: terminal.address });
    ended++;
  }
  rmSync(dir, { recursive: true, force: true });
  rmSync(join(stateDir, "agent-tools"), { recursive: true, force: true });
  return ended;
}
