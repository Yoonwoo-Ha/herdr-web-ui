import { expect, it } from "bun:test";
import { agentOf, whoRuns } from "../../../../packages/agents/index.ts";
import { claudeFedByProgram, claudeOwnsTerminal, claudePrints, claudeServesMcp } from "./claude-argv.ts";

it.each<[boolean, string[] | null]>([
  [true, ["claude", "--output-format", "stream-json", "--verbose", "--input-format", "stream-json", "--model=x"]],
  [true, ["claude", "--input-format=stream-json"]],
  [false, ["claude"]],
  [false, ["claude", "-p", "--output-format", "stream-json"]],
  [false, ["claude", "--input-format", "text"]],
  [false, ["claude", "--", "--input-format", "stream-json"]],
  [false, null],
])("answers %p for a Claude fed by another program: %j", (fed, argv) => {
  expect(claudeFedByProgram(argv)).toBe(fed);
});

it.each<[string[], boolean]>([
  [["claude", "-p", "hi"], true], [["claude", "--model", "opus", "--print"], true], [["node", "/x/cli.js", "-p"], true],
  [["claude"], false], [["claude", "--", "-p"], false], [["claude", "--append-system-prompt", "-p"], false], [[], false],
])("reads whether %j prints and exits", (argv, expected) => {
  expect(claudePrints(argv)).toBe(expected);
});

it.each<[string[], boolean]>([
  [["claude", "mcp", "serve"], true], [["claude", "mcp", "serve", "--debug"], true], [["claude", "--debug-file", "/x", "mcp", "serve"], true],
  [["node", "/x/node_modules/@anthropic-ai/claude-code/cli.js", "mcp", "serve"], true],
  [["claude"], false], [["claude", "mcp", "list"], false], [["claude", "--", "mcp", "serve"], false], [["claude", "fix mcp serve"], false], [[], false],
])("reads whether %j is an MCP server", (argv, expected) => {
  expect(claudeServesMcp(argv)).toBe(expected);
});

it.each<[string[], boolean]>([
  [["claude"], true], [["Claude", "42"], true], [["claude", "--", "--print"], true], [["C:\\bin\\claude.exe"], true], [["/home/sam/.local/share/claude/versions/2.1.358"], true],
  [["node", "--no-warnings", "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js"], true], [["bun", "/x/node_modules/@anthropic-ai/claude-code/cli.js"], true],
  [["claude", "-p", "hi"], false], [["claude", "--output-format", "stream-json", "--input-format", "stream-json"], false], [["omo"], false], [["bash", "claude"], false], [[], false],
])("reads whether somebody types to %j, as the new screens do", (argv, expected) => {
  const claude = agentOf("claude")!;
  expect([claudeOwnsTerminal(argv), whoRuns(claude, [["sh", "start.sh"], argv]) === claude]).toEqual([expected, expected]);
});
