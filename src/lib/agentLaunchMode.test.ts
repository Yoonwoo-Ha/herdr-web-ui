import { expect, it } from "bun:test";

import { launchArgsFault } from "../../shared/launch-rules.ts";
import { sanitizeAgentModels, AGENT_PERMISSIONS, CLAUDE_EFFORTS, CODEX_EFFORTS, firstPromptDelivery, savedPermission, skipPermission, withPermission, launchAgent, launchArgs, launchCapabilities, launchChoiceFault, launchDefaults, modelDraftAfterSync, modelSuggestions } from "./agentLaunchMode.ts";

const plain = { claudeLaunchMode: "default", codexLaunchMode: "default", agentPermissions: {} } as const;

it("adds nothing while both modes follow the agent's own configuration", () => {
  expect(launchArgs("claude", plain)).toBeUndefined();
  expect(launchArgs("codex", plain)).toBeUndefined();
  expect(launchAgent("claude", plain)).toEqual({ kind: "claude" });
});

it("starts Claude Code with its permission mode", () => {
  expect(launchArgs("claude", { ...plain, claudeLaunchMode: "plan" })).toEqual(["--permission-mode", "plan"]);
  expect(launchAgent("claude", { ...plain, claudeLaunchMode: "bypassPermissions" })).toEqual({ kind: "claude", args: ["--permission-mode", "bypassPermissions"] });
});

it("starts Codex with a sandbox and an approval policy together", () => {
  expect(launchArgs("codex", { ...plain, codexLaunchMode: "readOnly" })).toEqual(["--sandbox", "read-only", "--ask-for-approval", "on-request"]);
  expect(launchArgs("codex", { ...plain, codexLaunchMode: "auto" })).toEqual(["--sandbox", "workspace-write", "--ask-for-approval", "on-request"]);
  expect(launchArgs("codex", { ...plain, codexLaunchMode: "fullAccess" })).toEqual(["--sandbox", "danger-full-access", "--ask-for-approval", "never"]);
});

it("leaves other agents and a plain shell alone", () => {
  const set = { claudeLaunchMode: "plan", codexLaunchMode: "fullAccess", agentPermissions: {} } as const;
  expect(launchArgs("omp", set)).toBeUndefined();
  expect(launchAgent("copilot", set, { prompt: "Fix it" })).toEqual({ kind: "copilot" });
  expect(firstPromptDelivery("copilot", "Fix it")).toBe("pending");
  expect(launchAgent("gemini", set)).toEqual({ kind: "gemini" });
  expect(launchAgent("", set)).toBeNull();
});

it("names a model and an effort for the agents whose CLI documents them, and a positional prompt only where the separator makes it safe", () => {
  // Claude Code's parser runs a subcommand named by the first operand even after `--` (claude -- update ran the updater)
  expect(launchCapabilities("claude")).toEqual({ model: true, efforts: CLAUDE_EFFORTS, ultracode: true, positionalPrompt: false });
  // clap takes everything after `--` as the PROMPT positional (codex -- logout started the TUI)
  expect(launchCapabilities("codex")).toEqual({ model: true, efforts: CODEX_EFFORTS, ultracode: false, positionalPrompt: true });
  // Letta Code takes a prompt only with `-p`, its headless mode (letta-code 0.34.23, src/cli/args.ts)
  for (const kind of ["opencode", "kiro", "droid", ""]) expect(launchCapabilities(kind)).toEqual({ model: false, efforts: [], ultracode: false, positionalPrompt: false });
  for (const kind of ["omp", "pi", "gemini", "letta"]) expect(launchCapabilities(kind)).toEqual({ model: true, efforts: [], ultracode: false, positionalPrompt: false });
  expect(modelSuggestions("claude")).toEqual(["sonnet", "opus", "haiku"]);
  expect(modelSuggestions("codex")).toEqual([]);
});

it("puts the model, the effort and then the prompt after the mode, each in the agent's own syntax", () => {
  expect(launchArgs("claude", { ...plain, claudeLaunchMode: "plan" }, { model: "opus", effort: "high", prompt: "Fix the flaky test" }))
    .toEqual(["--permission-mode", "plan", "--model", "opus", "--effort", "high"]);
  expect(launchArgs("codex", plain, { model: "gpt-5-codex", effort: "xhigh", prompt: " Review the branch " }))
    .toEqual(["--model", "gpt-5-codex", "-c", "model_reasoning_effort=xhigh", "--", "Review the branch"]);
  expect(launchAgent("codex", plain, { prompt: "$review-pr" })).toEqual({ kind: "codex", args: ["--", "$review-pr"] });
  for (const prompt of ["logout", "update", "--help", "-p x"]) expect(launchArgs("codex", plain, { prompt })).toEqual(["--", prompt]);
  expect(launchArgs("codex", plain, { model: "  ", effort: "", prompt: "" })).toBeUndefined();
  // DeepSeek Harness: an effort only (the bridge saves it for dsh-tui, which has no such flag), never a model
  expect(launchArgs("dsh-tui", plain, { model: "dsh-deepseek-flash", effort: "off", prompt: "hi" })).toEqual(["--effort", "off"]);
  expect(launchChoiceFault("dsh-tui", { effort: "medium" })).toBe("effort");
});

it("offers Claude Code's five effort levels, with Ultracode a switch of its own rather than a level", () => {
  expect(CLAUDE_EFFORTS).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(launchCapabilities("claude").efforts).not.toContain("ultracode");
  expect(launchChoiceFault("claude", { effort: "ultracode" })).toBe("effort");
});

it("turns Ultracode on with one inline --settings object after the effort it keeps, and adds nothing while it is off", () => {
  const on = ["--settings", "{\"ultracode\":true}"];
  expect(launchArgs("claude", plain, { effort: "medium", ultracode: true })).toEqual(["--effort", "medium", ...on]);
  expect(launchArgs("claude", plain, { ultracode: true })).toEqual(on);
  expect(launchArgs("claude", { ...plain, claudeLaunchMode: "plan" }, { model: "opus", effort: "medium", ultracode: true, prompt: "Fix it" }))
    .toEqual(["--permission-mode", "plan", "--model", "opus", "--effort", "medium", ...on]);
  expect(launchAgent("claude", plain, { ultracode: true })).toEqual({ kind: "claude", args: on });
  expect(launchArgs("claude", plain, { effort: "high", ultracode: false })).toEqual(["--effort", "high"]);
  expect(launchArgs("claude", plain, { ultracode: false })).toBeUndefined();
  expect(launchChoiceFault("claude", { model: "opus", effort: "max", ultracode: true })).toBeNull();
});

it("refuses Ultracode for every agent but Claude Code, and never passes it there", () => {
  expect(launchChoiceFault("codex", { ultracode: true })).toBe("ultracode");
  expect(launchChoiceFault("omp", { ultracode: true })).toBe("ultracode");
  expect(launchChoiceFault("", { ultracode: true })).toBe("ultracode");
  expect(launchChoiceFault("codex", { ultracode: false })).toBeNull();
  expect(launchArgs("codex", plain, { effort: "high", ultracode: true })).toEqual(["-c", "model_reasoning_effort=high"]);
  expect(launchArgs("omp", plain, { ultracode: true })).toBeUndefined();
});

it("refuses a choice the launch does not take, and a model that would read as a flag", () => {
  expect(launchChoiceFault("claude", { model: "opus", effort: "max", prompt: "hi" })).toBeNull();
  expect(launchChoiceFault("opencode", { model: "", effort: "", prompt: "hi" })).toBeNull();
  expect(launchChoiceFault("opencode", { model: "gpt-5" })).toBe("model");
  expect(launchChoiceFault("omp", { model: "gpt-5" })).toBeNull();
  expect(launchChoiceFault("omp", { effort: "high" })).toBe("effort");
  expect(launchChoiceFault("codex", { effort: "ultracode" })).toBe("effort");
  expect(launchChoiceFault("claude", { model: "--dangerously-skip-permissions" })).toBe("model");
  expect(launchChoiceFault("claude", { model: "two words" })).toBe("model");
  expect(launchChoiceFault("", { prompt: "a shell takes none" })).toBe("prompt");
  expect(launchArgs("opencode", plain, { model: "gpt-5", effort: "high" })).toBeUndefined();
  expect(launchArgs("claude", plain, { model: "--dangerously-skip-permissions" })).toBeUndefined();
});

it("sends the first prompt as Codex's own argument, and as the bridge's pending message for every other agent", () => {
  expect(firstPromptDelivery("codex", "Fix it")).toBe("positional");
  expect(firstPromptDelivery("codex", "-v tell me")).toBe("positional");
  expect(firstPromptDelivery("claude", "Fix it")).toBe("pending");
  expect(firstPromptDelivery("omp", "Fix it")).toBe("pending");
  expect(firstPromptDelivery("opencode", "Fix it")).toBe("pending");
  expect(launchArgs("claude", plain, { prompt: "Fix it" })).toBeUndefined();
  expect(firstPromptDelivery("codex", "   ")).toBeNull();
  expect(firstPromptDelivery("", "Fix it")).toBeNull();
});

it("starts a new agent on the model and effort Settings > Agents sets for it, and on its own while none is set", () => {
  const none = { claudeLaunchModel: "", claudeLaunchEffort: "", codexLaunchModel: "", codexLaunchEffort: "", agentModels: {} };
  const set = { claudeLaunchModel: "opus[1m]", claudeLaunchEffort: "high", codexLaunchModel: "gpt-5-codex", codexLaunchEffort: "xhigh", agentModels: {} };
  expect(launchDefaults("claude", none)).toEqual({ model: "", effort: "" });
  expect(launchAgent("claude", plain, launchDefaults("claude", none))).toEqual({ kind: "claude" });
  expect(launchDefaults("claude", set)).toEqual({ model: "opus[1m]", effort: "high" });
  expect(launchAgent("codex", plain, launchDefaults("codex", set))).toEqual({ kind: "codex", args: ["--model", "gpt-5-codex", "-c", "model_reasoning_effort=xhigh"] });
  expect(launchDefaults("codex", { ...none, claudeLaunchModel: "opus", claudeLaunchEffort: "max" })).toEqual({ model: "", effort: "" });
  for (const kind of ["omp", "copilot", "gemini", ""]) expect(launchDefaults(kind, set)).toEqual({ model: "", effort: "" });
  // another agent's own model and effort, each on its own flag (agy's --effort, Copilot's --reasoning-effort)
  const agents = { ...none, agentModels: { agy: { model: "gemini-3-pro", effort: "xhigh" }, copilot: { model: "", effort: "low" } } };
  expect(launchAgent("agy", plain, launchDefaults("agy", agents))).toEqual({ kind: "agy", args: ["--model", "gemini-3-pro", "--effort", "xhigh"] });
  expect(launchAgent("copilot", plain, launchDefaults("copilot", agents))).toEqual({ kind: "copilot", args: ["--reasoning-effort", "low"] });
  expect(sanitizeAgentModels({ agy: { model: "x --yolo", effort: "ultra" }, opencode: { model: "m", effort: "" }, claude: { model: "opus", effort: "" }, gemini: { model: "gemini-2.5-pro", effort: "high" } }))
    .toEqual({ gemini: { model: "gemini-2.5-pro", effort: "" } });
  expect(launchDefaults("claude", { ...none, claudeLaunchModel: "opus --dangerously-skip-permissions", claudeLaunchEffort: "ultra" })).toEqual({ model: "", effort: "" });
});

it("keeps a model being typed that --model would refuse when another device changes the setting, and shows a kept one's change", () => {
  expect(modelDraftAfterSync("claude", "opus", "sonnet")).toBe("sonnet");
  expect(modelDraftAfterSync("claude", " sonnet ", "sonnet")).toBe(" sonnet ");
  expect(modelDraftAfterSync("claude", "opus --verbose", "sonnet")).toBe("opus --verbose");
});

it("starts each other agent on the permission flag Settings > Permissions chose for it, and on nothing it does not take", () => {
  const chosen = { ...plain, agentPermissions: { copilot: "on", kiro: "on", devin: "dangerous", omp: "write", muse: "sideways" } };
  expect(launchArgs("copilot", chosen)).toEqual(["--allow-all"]);
  // Kiro takes it on chat only, and herdr types kiro-cli for the kind
  expect(launchArgs("kiro", chosen)).toEqual(["chat", "--trust-all-tools"]);
  expect(launchArgs("devin", chosen)).toEqual(["--permission-mode", "dangerous"]);
  expect(launchAgent("omp", chosen)).toEqual({ kind: "omp", args: ["--approval-mode", "write"] });
  expect(launchArgs("muse", chosen)).toBeUndefined();
  expect(launchArgs("opencode", chosen)).toBeUndefined();
  expect(launchArgs("gjc", { ...plain, agentPermissions: { gjc: "on" } })).toBeUndefined();
});

it("changes one launch's permission from a dialog without touching what Settings keeps", () => {
  const saved = { ...plain, agentPermissions: { grok: "plan" } };
  expect(savedPermission(saved, "grok")).toBe("plan");
  expect(launchArgs("grok", withPermission(saved, "grok", "bypassPermissions"))).toEqual(["--permission-mode", "bypassPermissions"]);
  expect(launchArgs("grok", withPermission(saved, "grok", ""))).toBeUndefined();
  expect(launchArgs("claude", withPermission(saved, "claude", "plan"))).toEqual(["--permission-mode", "plan"]);
  expect(withPermission(saved, "grok", null)).toBe(saved);
  expect(saved.agentPermissions).toEqual({ grok: "plan" });
});

it("gives the server a launch it accepts for every agent's skip", () => {
  for (const [kind, permission] of Object.entries(AGENT_PERMISSIONS)) {
    const args = launchArgs(kind, { ...plain, agentPermissions: { [kind]: skipPermission(permission) } });
    expect(args?.length ?? 0).toBeGreaterThan(0);
    expect(launchArgsFault(kind, args!)).toBeNull();
  }
});
