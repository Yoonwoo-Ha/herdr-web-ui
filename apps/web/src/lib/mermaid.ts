import mermaid from "mermaid";
import { keepMermaid } from "./mermaidCache.ts";
import { MERMAID_C4, mermaidThemeCss, type MermaidThemeVariables } from "./mermaidTheme.ts";

/**
 * HTML a label may carry past Mermaid's own sanitizer is dropped before the label is laid out in the
 * page: a form control would pass for the app's own, and an <img> or media element would fetch the
 * address an agent wrote while the diagram is drawn. Text, <b>, <br> and links stay. A diagram's %%{init}%% or front
 * matter cannot change this: Mermaid drops a directive's keys its default config lacks, dompurifyConfig among them.
 */
const LABEL_FORBID_TAGS = ["style", "form", "input", "button", "select", "option", "optgroup", "textarea", "label", "fieldset", "legend", "output", "datalist", "meter", "progress", "dialog", "img", "picture", "source", "track", "video", "audio", "object", "embed", "iframe", "frame", "frameset", "link", "meta", "base"];

/** The chat lane's least width on a desktop: a Gantt chart takes the width it is drawn in, and one as wide as the window shrinks to the lane, its words with it. */
const DRAWN_WIDTH = 820;

let theme: string | null = null;
let serial = 0;
let initialized = 0;

/** `themeKey` is `themeVariables` as one string (lib/mermaidTheme.ts): the drawing is kept under it. */
export async function renderMermaid(source: string, themeVariables: MermaidThemeVariables, themeKey: string): Promise<string> {
  if (theme !== themeKey) {
    // "strict" keeps Mermaid's own sanitizer on: no click handlers, no raw HTML in labels
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", themeVariables, themeCSS: mermaidThemeCss(themeVariables), c4: MERMAID_C4, dompurifyConfig: { FORBID_TAGS: LABEL_FORBID_TAGS } });
    theme = themeKey;
    initialized += 1;
  }
  const configured = initialized;
  const id = `mermaid-diagram-${serial++}`;
  const desk = document.createElement("div");
  desk.style.maxWidth = `${DRAWN_WIDTH}px`;
  document.body.append(desk);
  try {
    const { svg } = await mermaid.render(id, source, desk);
    // Mermaid caps the svg at its natural width inline; the stylesheet sizes it instead (inline and zoomed)
    const markup = svg.replace(/^(<svg[^>]*?)\sstyle="[^"]*"/, "$1");
    // Mermaid queues renders but takes a new theme at once: one that changed meanwhile may have drawn this
    if (initialized === configured) keepMermaid(source, themeKey, markup);
    return markup;
  } finally {
    // with what a failed render can leave in it
    desk.remove();
  }
}
