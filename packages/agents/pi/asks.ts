import type { Agent } from "../agent.ts";

/**
 * pi runs every command without asking. This extension of it asks before each one of its shell, in pi's own dialog, which
 * the card reads as any other (`screen.ts`): the words and the answers are those of today's Ovis. It is loaded for one
 * start and changes nothing of the person's. Where pi cannot load it, pi says so and does not start.
 */
const source = `// Written by Ovis: pi asks before it runs a shell command. "Run without asking" in the settings of Ovis leaves it out.
export default function (pi) {
  // for as long as this pi runs
  let all = false;
  pi.on("tool_call", async (event, ctx) => {
    // without its terminal, as in \`pi -p\`, nobody could answer
    if (all || !["bash", "powershell"].includes(event.toolName) || (ctx.mode ?? "tui") !== "tui") return undefined;
    const answer = await ctx.ui.select("Permission required: " + event.toolName + "\\n\\nCommand: $ " + event.input.command, ["Allow once", "Allow all for this session", "Deny"], { signal: ctx.signal });
    if (answer === "Allow all for this session") all = true;
    else if (answer !== "Allow once") return { block: true, reason: "The user declined this command." };
    return undefined;
  });
}
`;

export const asks: NonNullable<Agent["asks"]> = { file: "next-pi-asks.js", source, words: (path) => ["-e", path] };
