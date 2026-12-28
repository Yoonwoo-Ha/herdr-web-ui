import { flushSync } from "react-dom";

/** The highlighter's word for a language that people name otherwise. */
const NAMES: Record<string, string> = {
  javascript: "js", jsx: "js", mjs: "js", cjs: "js", typescript: "ts", tsx: "ts", mts: "ts", python: "py", rust: "rs", golang: "go", sh: "bash", shell: "bash", zsh: "bash",
  console: "bash", yml: "yaml", patch: "diff", cpp: "c", "c++": "c", h: "c", kotlin: "java", kt: "java", swift: "rs", scss: "css", svg: "xml", vue: "html", svelte: "html",
  jsonc: "json", json5: "json", dockerfile: "docker", makefile: "make", markdown: "md", perl: "pl",
  cs: "csharp", "c#": "csharp", csx: "csharp", phtml: "php", rb: "ruby", rake: "ruby", gemspec: "ruby", ru: "ruby", podspec: "ruby", gemfile: "ruby", rakefile: "ruby", podfile: "ruby", sc: "scala", sbt: "scala", gradle: "groovy", jenkinsfile: "groovy",
  ps1: "powershell", psm1: "powershell", psd1: "powershell", pwsh: "powershell",
};
/** Those that it does not know, and another one does. */
const MORE = /^(?:csharp|php|ruby|scala|dart|groovy|powershell)$/;
/** Longer code stays plain: colours are not worth a phone standing still. */
export const MOST = 60_000;

export interface Token { text: string; type: string | undefined }

/** Whether code like this has any colours; so much of it tells. The highlighter takes a language it does not know as well, and gives it none. */
export const hasColours = async (code: string, language: string): Promise<boolean> => (await coloured(code.trimStart().slice(0, 10_000), language))?.some(({ type }) => type) ?? false;
/** Null for code that is too long for colours. */
export async function coloured(code: string, language: string): Promise<Token[] | null> {
  if (code.length > MOST) return null;
  const name = NAMES[language] ?? language;
  // both come with the first code on the screen that needs them, after the page itself
  if (MORE.test(name)) return (await import("./more-colours.ts")).tokensOf(code, name);
  const { tokenize } = await import("@speed-highlight/core");
  const tokens: Token[] = [];
  await tokenize(code, name, (text, type) => { tokens.push({ text, type }); });
  return tokens;
}

/**
 * Has `draws` put the colours in once nothing is marked in `own`, nor being marked there. Its text is drawn anew then, and what is marked would begin
 * and end elsewhere, at the beginning of a line: other text would be copied. It is drawn at once, before anybody can mark something. Not once `over` has ended.
 */
export function onceUnmarked(own: () => Element | null, over: AbortController, draws: () => void): void {
  const { signal } = over;
  const look = (): void => {
    const there = own(), chosen = getSelection();
    if (signal.aborted || (there && (there.matches(":active") || (chosen && !chosen.isCollapsed && Array.from({ length: chosen.rangeCount }, (_, n) => chosen.getRangeAt(n)).some((range) => range.intersectsNode(there)))))) return;
    over.abort();
    flushSync(draws);
  };
  document.addEventListener("selectionchange", look, { signal });
  // it is pressed until this is over
  for (const end of ["pointerup", "pointercancel"]) addEventListener(end, () => { setTimeout(look); }, { signal });
  look();
}
