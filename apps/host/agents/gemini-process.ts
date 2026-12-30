const SCRIPTS = /(?:^|[\\/])(?:node|bun)(?:\.exe)?$/i, GEMINI = /(?:^|[\\/])gemini(?:\.(?:js|exe|cmd))?$/i, PACKAGE = /[\\/]@google[\\/]gemini-cli[\\/]/i;

/** Gemini CLI by its command: a script of node or bun, or a program of its own. The new screens have the same (packages/agents/gemini/); services/next-starts.test.ts holds the two together. */
export function isGeminiProcess([program = "", ...rest]: readonly string[]): boolean {
  if (!SCRIPTS.test(program)) return GEMINI.test(program);
  const script = rest.find((word) => !word.startsWith("-")) ?? "";
  return GEMINI.test(script) || PACKAGE.test(script);
}
