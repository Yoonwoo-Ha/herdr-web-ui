import mermaid from "mermaid";
import { keepMermaid } from "./mermaidCache.ts";

let theme: "dark" | "default" | null = null;
let serial = 0;
let initialized = 0;

export async function renderMermaid(source: string, dark: boolean): Promise<string> {
  const wanted = dark ? "dark" : "default";
  if (theme !== wanted) {
    // "strict" keeps Mermaid's own sanitizer on: no click handlers, no raw HTML in labels
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: wanted });
    theme = wanted;
    initialized += 1;
  }
  const configured = initialized;
  const id = `mermaid-diagram-${serial++}`;
  try {
    const { svg } = await mermaid.render(id, source);
    // Mermaid caps the svg at its natural width inline; the stylesheet sizes it instead (inline and zoomed)
    const markup = svg.replace(/^(<svg[^>]*?)\sstyle="[^"]*"/, "$1");
    // Mermaid queues renders but takes a new theme at once: one that changed meanwhile may have drawn this
    if (initialized === configured) keepMermaid(source, dark, markup);
    return markup;
  } finally {
    // a failed render can leave its error graphic appended to <body>
    document.getElementById(`d${id}`)?.remove();
  }
}
