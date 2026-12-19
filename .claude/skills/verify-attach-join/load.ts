import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { ModuleKind, ScriptTarget } from "typescript/sync";
import { getTsApi } from "../../../scripts/ts-api.ts";
import { processFile, registryFile, variant, type Mutation } from "./mutants.ts";
import * as connections from "../../../apps/host/core/connections.ts";
import * as flow from "../../../apps/host/terminal/output-window.ts";
import * as compression from "../../../apps/host/terminal/output-zstd.ts";
import * as negotiation from "../../../packages/protocol/terminal-zstd.ts";
import * as output from "../../../apps/host/terminal/attach-output.ts";
import * as core from "../../../apps/host/herdr-core/attach-session.ts";
import { onOtherMachine } from "../../../packages/hc/snapshot.ts";
import { isCodexExecutable } from "../../../apps/host/herdr-core/codex-executable.ts";
import { UUID } from "../../../apps/host/agents/codex/codex-transcript-parser.ts";
import * as receipts from "../../../packages/protocol/receipt-resume.ts";
import * as ledger from "../../../apps/host/terminal/input-ledger.ts";
import * as channel from "../../../apps/host/herdr/channel.ts";
import * as leases from "../../../apps/host/terminal/typing-lease.ts";
import type { createTerminalRegistry } from "../../../apps/host/core/terminals.ts";

/** The only clock seen by the loaded modules. Equal deadlines follow registration order. */
export class Clock {
  now = 0;
  private next = 0;
  private jobs = new Map<number, { at: number; run: () => void }>();
  set = (run: () => void, delay: number) => {
    const id = ++this.next;
    this.jobs.set(id, { at: this.now + delay, run });
    return id;
  };
  clear = (id: number) => { this.jobs.delete(id); };
  tick(): boolean {
    const next = [...this.jobs].sort((a, b) => a[1].at - b[1].at)[0];
    if (!next) return false;
    const [id, { at, run }] = next;
    this.now = at;
    this.clear(id);
    run();
    return true;
  }
}

/** Compile the checkout, not a model. Only the named imports can resolve; never fall back to
 * requiring a real host or runtime. No process-wide mock or timer patch survives a schedule. */
export function compile(mutation?: Mutation) {
  const files = ["apps/host/agents/codex/codex-resume-hint.ts", "apps/host/core/attach-batch.ts", processFile, registryFile];
  const compiled = files.map(file => {
    const text = readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8");
    const js = getTsApi().transpileModule(variant(file, text, mutation), {
      compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.CommonJS },
    }).outputText;
    return new Function("require", "exports", "setTimeout", "clearTimeout", "Date", "Bun", "console", `${js}\n//# sourceURL=attach-check/${file}`);
  });
  return (clock: Clock, edges: Record<string, object>) => {
    // by repository path: what each loaded module's specifier names from its own folder
    const imports: Record<string, object> = {
      "apps/host/core/connections.ts": connections, "apps/host/terminal/output-window.ts": flow, "apps/host/terminal/attach-output.ts": output,
      "apps/host/terminal/output-zstd.ts": compression, "packages/protocol/terminal-zstd.ts": negotiation,
      "apps/host/herdr-core/attach-session.ts": core, "packages/protocol/receipt-resume.ts": receipts,
      "packages/hc/snapshot.ts": { onOtherMachine },
      "apps/host/herdr-core/codex-executable.ts": { isCodexExecutable },
      "apps/host/agents/codex/codex-transcript-parser.ts": { UUID },
      // a ledger of its own per schedule: the stamps a schedule's frames carry never depend on the one before
      "apps/host/terminal/input-ledger.ts": { ...ledger, inputLedger: new ledger.InputLedger() },
      "apps/host/herdr/channel.ts": channel,
      "apps/host/terminal/typing-lease.ts": { ...leases, typingLeases: new leases.TypingLeases() },
      "apps/host/terminal/input-guard.ts": {}, "apps/host/terminal/mirror.ts": {}, "apps/host/terminal/windows-control.ts": {},
      "apps/host/panes/conversation-monitor.ts": { ConversationMonitor: class { unwatch() {} } },
      ...edges,
    };
    const requireFrom = (file: string) => (specifier: string) => {
      const key = posix.join(posix.dirname(file), specifier);
      if (!Object.hasOwn(imports, key)) throw new Error(`unexpected terminal dependency: ${key}`);
      return imports[key];
    };
    for (const [i, fn] of compiled.entries()) {
      const exports = {};
      fn(requireFrom(files[i]!), exports, clock.set, clock.clear, { now: () => clock.now },
        { which: () => "/fixture/terminal", stripANSI: Bun.stripANSI }, {
          error(message: string) {
            if (message !== "terminal attach for pane p failed to start: fixture spawn failure") throw new Error(message);
          },
        });
      imports[files[i]!] = exports;
    }
    const loaded = imports[registryFile];
    if (!loaded || !("createTerminalRegistry" in loaded) || typeof loaded.createTerminalRegistry !== "function")
      throw new Error("terminal registry export missing");
    return loaded.createTerminalRegistry as typeof createTerminalRegistry;
  };
}
