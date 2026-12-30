import sdkGuide from "../../skills/ovis-workspace/references/sdk.md" with { type: "text" };
import agentsGuide from "../../skills/ovis-workspace/references/agents.md" with { type: "text" };
import machinesGuide from "../../skills/ovis-workspace/references/machines.md" with { type: "text" };
import { orchestrationGuide } from "./worker-prompts.ts";
import worktreesGuide from "../../skills/ovis-workspace/references/worktrees.md" with { type: "text" };
import browserGuide from "../../skills/ovis-workspace/references/browser.md" with { type: "text" };
import recoveryGuide from "../../skills/ovis-workspace/references/recovery.md" with { type: "text" };

export const guides: ReadonlyMap<string, string> = new Map([
  ["sdk", sdkGuide],
  ["agents", agentsGuide],
  ["machines", machinesGuide],
  ["orchestration", orchestrationGuide],
  ["worktrees", worktreesGuide],
  ["browser", browserGuide],
  ["recovery", recoveryGuide],
]);
