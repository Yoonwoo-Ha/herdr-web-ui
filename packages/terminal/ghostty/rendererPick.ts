export type RendererKind = "webgl2" | "dom";

/** what the page's WebGL2 context says about itself: null when there is none, or it names no renderer */
export interface GpuProbe { readonly renderer: string | null }

/**
 * Rasterizers that draw on the CPU. WebGL2 there costs more main-thread time than the DOM rows, so the
 * terminal keeps the DOM: Chrome's SwiftShader (every headless CI runner and VM), Mesa's llvmpipe,
 * softpipe and lavapipe, and Windows' Basic Render Driver.
 */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|lavapipe|software rasterizer|microsoft basic render/i;

export function softwareRenderer(renderer: string): boolean {
  return SOFTWARE.test(renderer);
}

/** The renderer a page draws with: a forced choice wins (tests and the switch), else WebGL2 only on a real GPU. */
export function pickRenderer(probe: GpuProbe, forced: RendererKind | null = null): RendererKind {
  if (forced !== null) return forced;
  const { renderer } = probe;
  return renderer !== null && renderer.trim() !== "" && !softwareRenderer(renderer) ? "webgl2" : "dom";
}

/** what Auto picks, and why a pane that would draw with WebGL2 draws with DOM instead (shown in data-renderer-fallback) */
export interface AutoPick { readonly kind: RendererKind; readonly reason?: "context-lost" }

/**
 * Settings' Auto: WebGL2 on a desktop (a fine pointer) with a real GPU; DOM on a phone or a tablet until one is measured,
 * on a software GPU or with no WebGL2, and for the rest of the session once the context was lost again and again.
 */
export function autoRenderer(probe: GpuProbe, page: { readonly desktop: boolean; readonly lost: boolean }): AutoPick {
  if (!page.desktop) return { kind: "dom" };
  // before the GPU: a session that lost its context makes none to read the GPU's name
  if (page.lost) return { kind: "dom", reason: "context-lost" };
  return { kind: pickRenderer(probe) };
}

/** Settings > Terminal's choice */
export type RendererChoice = "auto" | RendererKind;

export const RENDERER_CHOICES: readonly RendererChoice[] = ["auto", "webgl2", "dom"];

/**
 * This tab's Settings choice, as Settings holds it (SettingsProvider keeps it here): a terminal opened in this tab takes
 * it even where storage refused to keep it. null until Settings has loaded; storage answers then.
 */
let chosenHere: RendererChoice | null = null;
export function settingsRenderer(): RendererChoice | null { return chosenHere; }

/** the stored choice: Settings writes it as JSON, the switch before it wrote the bare word; anything else is Auto */
export function storedChoice(stored: string | null): RendererChoice {
  if (stored === null) return "auto";
  let value: unknown = stored;
  try { value = JSON.parse(stored); } catch { /* the bare word of the old switch */ }
  return RENDERER_CHOICES.find((choice) => choice === value) ?? "auto";
}

/**
 * Reads the GPU name from a context: the unmasked renderer only. A browser that hides it gives a generic masked name
 * ("WebKit WebGL") that a software GPU gives too, so it names no GPU and Auto keeps the DOM.
 */
export function probeGpu(gl: WebGL2RenderingContext | null): GpuProbe {
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  if (!gl || !info) return { renderer: null };
  const name: unknown = gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  return { renderer: typeof name === "string" ? name : null };
}

export const RENDERER_KEY = "ovis:renderer";

/** The force switch: `?renderer=dom|webgl2` in the address, else Settings' choice (`localStorage["ovis:renderer"]`), else none (Auto). */
export function forcedRenderer(search: string, stored: string | null): RendererKind | null {
  const addressed = new URLSearchParams(search).get("renderer");
  const asked = addressed === "dom" || addressed === "webgl2" ? addressed : storedChoice(stored);
  return asked === "dom" || asked === "webgl2" ? asked : null;
}
