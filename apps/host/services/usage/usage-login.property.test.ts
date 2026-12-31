import { expect, test } from "bun:test";
import { join } from "node:path";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { UsageLoginService } from "./usage-login.ts";
import { systemUsageContext } from "./usage-system.ts";

test("sign-in discovers agents added after startup, and never probes a shell for a watcher (#8729, #8979)", async () => {
  const ids = ["claude", "codex", "grok", "opencode", "devin", "kimi"];
  const context = systemUsageContext();
  const path = join(context.home, ".local", "bin");
  await fc.assert(fc.asyncProperty(fc.subarray(ids), fc.subarray(ids), fc.boolean(), async (installed, requested, watch) => {
    const queried: string[] = [];
    const service = new UsageLoginService(context.home, { PATH: "" }, {
      ...context,
      find: async (name) => {
        queried.push(name);
        return installed.includes(name) ? { executable: join(path, name), path } : null;
      },
    });
    const request = new Request(`http://localhost/api/usage/login?providers=${requested.join(",")}`);
    const result = await service.handle(request, undefined, null, watch);
    const { providers } = await result.json() as { providers: { id: string; installed: boolean }[] };
    expect(queried.sort()).toEqual(watch ? [] : [...requested].sort());
    expect(providers.filter((p) => p.installed).map((p) => p.id).sort()).toEqual(watch ? [] : requested.filter((id) => installed.includes(id)).sort());
  }), { examples: [[["claude"], ["claude", "codex"], false], [["claude"], ["claude"], true]] });
});
