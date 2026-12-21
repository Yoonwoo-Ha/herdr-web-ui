import { autoRenderer, forcedRenderer, probeGpu, RENDERER_KEY, settingsRenderer, type AutoPick, type GpuProbe } from "../rendererPick.ts";
import { ATLAS_MIN_HEIGHT, ATLAS_SIZE, chooseAtlasSize, GlyphAtlas } from "./atlas.ts";
import { LINES_PER_CELL } from "./lines.ts";
import { GLYPH_FLOATS, GLYPH_FRAGMENT, GLYPH_VERTEX, RECT_FLOATS, RECT_FRAGMENT, RECT_VERTEX } from "./shaders.ts";

/** the three passes of a pane's frame: rectangles first (backgrounds), then glyphs, then rectangles again (lines) */
export const PASSES = ["under", "glyphs", "over"] as const;
export type Pass = (typeof PASSES)[number];
/** instances one grid row may hold in each pass: a background and a glyph a cell, an underline and a strike a cell */
/** a row's background pass holds a background a cell and the selection's one rectangle: two a column is room for both */
export const PER_CELL: Readonly<Record<Pass, number>> = { under: 2, glyphs: 1, over: LINES_PER_CELL };
const FLOATS: Readonly<Record<Pass, number>> = { under: RECT_FLOATS, glyphs: GLYPH_FLOATS, over: RECT_FLOATS };

/**
 * A pane's instance data on the GPU: one slot per grid row (and one for the row over the first), each as wide as a row
 * can need, so a row that changed is uploaded alone and nothing is allocated per frame. Unused instances are zero sized.
 */
export interface PaneBuffers {
  readonly rows: number;
  readonly cols: number;
  readonly generation: number;
  readonly vaos: Readonly<Record<Pass, WebGLVertexArrayObject>>;
  readonly buffers: Readonly<Record<Pass, WebGLBuffer>>;
  /** Number of live floats in each physical slot, including the row above the viewport. */
  readonly lengths: Readonly<Record<Pass, Uint32Array>>;
  /** each slot's place on the canvas, top and height in device pixels (shaders.ts) */
  readonly places: WebGLTexture;
}

/** a context lost this long without coming back temporarily falls back to DOM while still listening for restore */
const RESTORE_WAIT_MS = 1000;
const LOSSES_IN = 60_000;
const MAX_LOSSES = 2;
/** grace period before shrinking the backdrop canvas to 1×1 while hidden or with 0 visible WebGL panes */
const BACKDROP_SHRINK_MS = 2000;
/** what the backdrop's context asks for; Auto's look at the GPU asks for the same */
const CONTEXT: WebGLContextAttributes = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true, powerPreference: "low-power" };
/** sessionStorage: the context was lost MAX_LOSSES times in a minute, so Auto draws with DOM for the rest of the session */
const LOST_KEY = "ovis:renderer-lost";

interface Programs {
  rect: WebGLProgram;
  glyph: WebGLProgram;
  quad: WebGLBuffer;
  atlas: GlyphAtlas;
  /** the uniforms each frame sets, looked up once */
  rectSize: WebGLUniformLocation;
  glyphSize: WebGLUniformLocation;
  rectPlaces: WebGLUniformLocation;
  rectPerSlot: WebGLUniformLocation;
  glyphPlaces: WebGLUniformLocation;
  glyphPerSlot: WebGLUniformLocation;
  atlasSize: WebGLUniformLocation;
  atlasUnit: WebGLUniformLocation;
  darkInk: WebGLUniformLocation;
}

function compile(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram {
  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`webgl2 shader: ${gl.getShaderInfoLog(shader)}`);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`webgl2 program: ${gl.getProgramInfoLog(program)}`);
  return program;
}

/** a vertex array: the unit quad at location 0, then the per-instance attributes of `sizes` floats each from `buffer` */
function instanced(gl: WebGL2RenderingContext, quad: WebGLBuffer, buffer: WebGLBuffer, sizes: readonly number[]): WebGLVertexArrayObject {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const stride = sizes.reduce((a, b) => a + b, 0) * 4;
  let offset = 0;
  sizes.forEach((size, i) => {
    gl.enableVertexAttribArray(i + 1);
    gl.vertexAttribPointer(i + 1, size, gl.FLOAT, false, stride, offset);
    gl.vertexAttribDivisor(i + 1, 1);
    offset += size * 4;
  });
  gl.bindVertexArray(null);
  return vao;
}

const ATTRIBUTES: Readonly<Record<Pass, readonly number[]>> = { under: [4, 4], glyphs: [4, 2, 4, 3], over: [4, 4] };

function build(gl: WebGL2RenderingContext, onFace: () => void): Programs {
  const atlasSize = chooseAtlasSize(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) || ATLAS_SIZE;
  const initialHeight = Math.min(atlasSize, ATLAS_MIN_HEIGHT);
  const quad = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  // Mutable RGBA8 storage starts at 4096×256 (4 MiB) and grows height on demand up to atlasSize×atlasSize.
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, atlasSize, initialHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  for (const param of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, param, gl.NEAREST);
  for (const param of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, param, gl.CLAMP_TO_EDGE);
  const rect = compile(gl, RECT_VERTEX, RECT_FRAGMENT), glyph = compile(gl, GLYPH_VERTEX, GLYPH_FRAGMENT);
  return {
    rect, glyph, quad, atlas: new GlyphAtlas(gl, texture, onFace, atlasSize, initialHeight),
    rectSize: gl.getUniformLocation(rect, "size")!, glyphSize: gl.getUniformLocation(glyph, "size")!,
    rectPlaces: gl.getUniformLocation(rect, "places")!, rectPerSlot: gl.getUniformLocation(rect, "perSlot")!,
    glyphPlaces: gl.getUniformLocation(glyph, "places")!, glyphPerSlot: gl.getUniformLocation(glyph, "perSlot")!,
    atlasSize: gl.getUniformLocation(glyph, "atlasSize")!, atlasUnit: gl.getUniformLocation(glyph, "atlas")!,
    darkInk: gl.getUniformLocation(glyph, "darkInk")!,
  };
}

/** a rectangle on the backdrop, in its device pixels from its top left */
export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** a pane's text layer on the backdrop: its top left, and the part of it that shows (cut to its pane and the backdrop) */
export interface PaneAt { readonly x: number; readonly y: number; readonly clip: Box }

/** a pane the backdrop composes: where it is, and how it draws its rows from the GPU there (webgl/rows.ts) */
export interface BackdropPane {
  /** the box it drew into last; null before it drew, or once the backdrop was cleared */
  drawn: Box | null;
  place(): PaneAt | null;
  forgetPlace(): void;
  drawAt(at: PaneAt): void;
}

const sameBox = (a: Box, b: Box): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/**
 * The page's one WebGL2 context, drawing on the backdrop: one canvas laid first in the pane grid (`.pane-canvas`), under
 * every pane. Each pane draws its text straight into its own rectangle of it, in its own frame, so a frame hands the
 * compositor one picture whatever the pane count, and every element of a pane (cursor, IME composition, pictures above
 * the text, menus, scrollbars, borders) stays above the text and takes the pointer. The drawing buffer is kept between
 * frames: a pane that did not change is not drawn again. Browsers keep about 16 contexts per page, so 50 panes share this
 * one. A context lost past RESTORE_WAIT_MS temporarily renders via DOM while still listening for `webglcontextrestored`;
 * MAX_LOSSES within LOSSES_IN (or a failed rebuild) drops the page to DOM for good (`dropped`, then `onDrop`).
 */
export class GlHost {
  dropped = false;
  /** temporarily fell back to DOM after RESTORE_WAIT_MS while keeping the canvas alive for `webglcontextrestored` */
  suspended = false;
  /** dropped because the context was lost MAX_LOSSES times in a minute (Auto then keeps the session on DOM) */
  lostRepeatedly = false;
  /** for browser scripts: rows encoded for the GPU and mirror rows written, over the page's life */
  readonly counts = { encoded: 0, mirrorWrites: 0 };
  private programs: Programs | null;
  private readonly losses: number[] = [];
  private restoreTimer: ReturnType<typeof setTimeout> | null = null;
  private shrinkTimer: ReturnType<typeof setTimeout> | null = null;
  private shrunk = false;
  private readonly dropListeners = new Set<() => void>();
  private readonly suspendListeners = new Set<() => void>();
  private readonly restoreListeners = new Set<() => void>();
  private readonly repaintListeners = new Set<() => void>();
  /** the panes drawn on the backdrop, in the order they were made */
  private readonly panes = new Set<BackdropPane>();
  /** a pane moved, hid, came or went since the backdrop was last composed: the next draw composes it whole */
  private layoutDirty = true;
  private composeFrame = 0;
  private dpr = 0;
  /** the pane grid the backdrop lies in, once a pane asked for it */
  private container: HTMLElement | null = null;
  private readonly sizer = typeof ResizeObserver === "function" ? new ResizeObserver(() => this.layoutChanged()) : null;
  private scale: MediaQueryList | null = null;
  private readonly scaleChanged = (): void => this.layoutChanged();
  private readonly onVisibilityChange = (): void => {
    if (this.dropped) return;
    if (document.hidden) {
      this.scheduleShrink();
      return;
    }
    this.cancelShrink();
    if (!this.suspended && (this.shrunk || this.panes.size > 0)) {
      this.shrunk = false;
      this.layoutChanged();
    }
  };
  /** taken before any loss: a lost context answers getExtension with null, so it could not be asked for then */
  private readonly loseContext: WEBGL_lose_context | null;
  /** goes up with every context the host builds: pane buffers of an older one are gone */
  private generation = 0;

  private constructor(private readonly canvas: HTMLCanvasElement, private readonly gl: WebGL2RenderingContext) {
    this.loseContext = gl.getExtension("WEBGL_lose_context");
    this.programs = build(gl, () => this.facesArrived());
    this.generation++;
    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.programs = null;
      this.cancelShrink();
      // the backdrop draws nothing while the context is away: the panes' own DOM selection shows meanwhile
      this.container?.setAttribute("data-backdrop-lost", "");
      const now = performance.now();
      this.losses.push(now);
      while (this.losses.length > 0 && now - this.losses[0]! > LOSSES_IN) this.losses.shift();
      if (this.losses.length >= MAX_LOSSES) {
        this.lostRepeatedly = true;
        this.drop(`the context was lost ${MAX_LOSSES} times in a minute`);
      } else {
        this.restoreTimer ??= setTimeout(() => this.suspend("the context did not come back within a second"), RESTORE_WAIT_MS);
      }
    });
    canvas.addEventListener("webglcontextrestored", () => {
      if (this.dropped) return;
      try {
        this.programs = build(gl, () => this.facesArrived());
        this.generation++;
      } catch (error) {
        // a context that came back but cannot build its programs draws nothing: the page goes to DOM now
        this.drop(`the context came back but could not draw (${String(error)})`);
        return;
      }
      if (this.restoreTimer !== null) clearTimeout(this.restoreTimer);
      this.restoreTimer = null;
      const wasSuspended = this.suspended;
      this.suspended = false;
      this.shrunk = false;
      this.canvas.hidden = false;
      this.container?.removeAttribute("data-backdrop-lost");
      if (wasSuspended) {
        if (this.container?.isConnected) this.container.setAttribute("data-backdrop", "");
        for (const listener of [...this.restoreListeners]) listener();
      }
      // a new context holds nothing: every pane is placed and drawn again, whatever moved while it was gone
      this.layoutChanged();
      this.repaint();
    });
    // a face that loads late (the Hangul and icon fonts load on demand) changes glyphs a slot already holds: start over
    document.fonts?.addEventListener("loadingdone", () => this.facesArrived());
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  private facesPending = false;

  /** faces arrived (a face the atlas asked for, or any document face): its glyphs are drawn again, once per task */
  private facesArrived(): void {
    if (this.facesPending) return;
    this.facesPending = true;
    queueMicrotask(() => {
      this.facesPending = false;
      if (!this.programs || this.dropped || this.suspended) return;
      this.programs.atlas.fontsChanged();
      this.repaint();
    });
  }

  /** a host, or null where this browser cannot draw this way (no WebGL2, a small texture limit) */
  static create(): GlHost | null {
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.className = "ghostty-backdrop";
    canvas.setAttribute("aria-hidden", "true");
    // no failIfMajorPerformanceCaveat: a forced WebGL2 must draw on a software GPU too; Auto reads the GPU's name before it makes one (pageGpu).
    // The buffer is kept: a pane draws only when it changed, and every other pane's text must stay on the backdrop
    const gl = canvas.getContext("webgl2", CONTEXT);
    if (!gl) return null;
    if (chooseAtlasSize(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) === 0) return null;
    try {
      return new GlHost(canvas, gl);
    } catch {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      return null;
    }
  }

  get atlas(): GlyphAtlas | null { return this.programs?.atlas ?? null; }

  onDrop(listener: () => void): () => void {
    this.dropListeners.add(listener);
    return () => this.dropListeners.delete(listener);
  }

  /** told when the context stays lost past RESTORE_WAIT_MS and panes should render via DOM temporarily */
  onSuspend(listener: () => void): () => void {
    this.suspendListeners.add(listener);
    return () => this.suspendListeners.delete(listener);
  }

  /** told when a temporarily suspended context recovers via `webglcontextrestored` */
  onRestore(listener: () => void): () => void {
    this.restoreListeners.add(listener);
    return () => this.restoreListeners.delete(listener);
  }

  /** told when every pane must draw again: the context came back, or the glyphs were drawn again */
  onRepaint(listener: () => void): () => void {
    this.repaintListeners.add(listener);
    return () => this.repaintListeners.delete(listener);
  }

  /** a pane drawn on the backdrop: composed with the others whenever any of them moves; call the answer when it goes */
  addPane(pane: BackdropPane): () => void {
    this.panes.add(pane);
    this.layoutChanged();
    return () => {
      this.panes.delete(pane);
      this.layoutChanged();
    };
  }

  /**
   * something may have moved a pane on the backdrop (a resize, a frame placed or hidden, a scroll inside a pane, the
   * screen's scale): the next draw clears the backdrop and draws every pane where it is now, in one frame at the latest
   */
  layoutChanged(): void {
    this.layoutDirty = true;
    if (this.composeFrame !== 0 || typeof requestAnimationFrame !== "function") return;
    this.composeFrame = requestAnimationFrame(() => {
      this.composeFrame = 0;
      // Pane motion changes the clip and origin without a DOM mutation on each frame.
      // Sample the animated boxes before paint, including the final frame after the move.
      const moving = this.container?.hasAttribute("data-pane-motion");
      if (this.layoutDirty || moving) this.compose();
      if (moving && !this.dropped && !this.suspended) this.layoutChanged();
    });
  }

  /**
   * shows `pane`'s rows: drawn alone into its own box while no pane moved, else the whole backdrop is composed again.
   * Hidden panes return early without calling `drawAt` (and therefore without running `prepare()`). Two panes never
   * draw into each other's boxes: a pane drawn later cannot wipe one drawn before it.
   */
  show(pane: BackdropPane): void {
    if (!this.programs || this.dropped || this.suspended) return;
    if (typeof document !== "undefined" && document.hidden) return;
    if (this.shrunk || this.layoutDirty || !this.panes.has(pane)) { this.compose(); return; }
    const at = pane.place();
    if (!at) return;
    this.cancelShrink();
    if (pane.drawn && !sameBox(at.clip, pane.drawn)) { this.compose(); return; }
    pane.drawAt(at);
  }

  /** clears the backdrop and draws every visible pane where it is now */
  private compose(): void {
    // a lost or suspended context composes nothing: the layout stays dirty for the composition that follows its return
    if (!this.programs || this.dropped || this.suspended) return;
    if (typeof document !== "undefined" && document.hidden) {
      this.scheduleShrink();
      return;
    }
    this.cancelShrink();
    this.shrunk = false;
    this.layoutDirty = false;
    this.fitBackdrop();
    const { gl } = this;
    // a pane brought up to date here can start the shared atlas over, which every pane drawn before it sampled: the
    // backdrop is then composed once more, from rows written against the new atlas
    for (let attempt = 0; attempt < 2; attempt++) {
      const epoch = this.programs.atlas.epoch;
      let visibleCount = 0;
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (const pane of this.panes) {
        pane.forgetPlace();
        pane.drawn = null;
        const at = pane.place();
        if (at) {
          visibleCount++;
          pane.drawAt(at);
        }
      }
      if (!this.programs || this.programs.atlas.epoch === epoch) {
        if (visibleCount === 0) this.scheduleShrink();
        else this.cancelShrink();
        return;
      }
    }
  }

  private hasVisiblePane(): boolean {
    for (const pane of this.panes) {
      if (pane.place() !== null) return true;
    }
    return false;
  }

  /** Shrinks the drawing buffer to 1×1 after a grace period while hidden or with 0 visible WebGL panes to free VRAM. */
  private scheduleShrink(): void {
    if (this.shrunk || this.shrinkTimer !== null || this.dropped || this.suspended) return;
    this.shrinkTimer = setTimeout(() => {
      this.shrinkTimer = null;
      if (this.dropped || this.suspended || this.shrunk) return;
      if (typeof document !== "undefined" && !document.hidden && this.hasVisiblePane()) return;
      this.shrunk = true;
      if (this.canvas.width !== 1) this.canvas.width = 1;
      if (this.canvas.height !== 1) this.canvas.height = 1;
      for (const pane of this.panes) pane.drawn = null;
    }, BACKDROP_SHRINK_MS);
  }

  private cancelShrink(): void {
    if (this.shrinkTimer !== null) {
      clearTimeout(this.shrinkTimer);
      this.shrinkTimer = null;
    }
  }

  /**
   * lays the backdrop first in `container` (a `.pane-canvas`) and answers true, or answers false when it lies in another
   * grid still on the page: that grid's panes are the ones drawn on it, this one draws with DOM
   */
  mount(container: HTMLElement): boolean {
    if (this.container === container) return true;
    if (this.container?.isConnected) return false;
    // the grid's own attribute, not a class: the grid's className belongs to React, which writes it whole
    this.container?.removeAttribute("data-backdrop");
    if (this.container) this.sizer?.unobserve(this.container);
    this.container = container;
    container.prepend(this.canvas);
    container.setAttribute("data-backdrop", "");
    this.sizer?.observe(container);
    this.layoutChanged();
    return true;
  }

  /** the backdrop's box on the page, in CSS pixels: a pane reads it with its own, so a scroll that moves both moves neither */
  backdropBox(): DOMRect { return this.canvas.getBoundingClientRect(); }

  /** the backdrop's size in device pixels */
  get size(): { readonly width: number; readonly height: number } { return { width: this.canvas.width, height: this.canvas.height }; }

  /** sizes the backdrop to its grid at the screen's scale; the composition that calls it draws every pane again */
  private fitBackdrop(): void {
    const container = this.container;
    if (!container) return;
    const dpr = typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1;
    if (dpr !== this.dpr && typeof matchMedia === "function") {
      // a window moved to a screen of another scale keeps its CSS size: no resize tells of it
      this.scale?.removeEventListener("change", this.scaleChanged);
      this.scale = matchMedia(`(resolution: ${dpr}dppx)`);
      this.scale.addEventListener("change", this.scaleChanged);
    }
    this.dpr = dpr;
    // clientWidth/clientHeight round to CSS pixels first, losing a device pixel on fractional layouts.
    const box = this.backdropBox();
    const width = Math.max(1, Math.round(box.width * dpr)), height = Math.max(1, Math.round(box.height * dpr));
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
  }

  private repaint(): void {
    for (const listener of [...this.repaintListeners]) listener();
  }

  /** whether `pane` still holds buffers of the current context at its size (else the pane makes new ones and uploads every row) */
  current(pane: PaneBuffers | null, rows: number, cols: number): pane is PaneBuffers {
    return pane !== null && pane.generation === this.generation && pane.rows === rows && pane.cols === cols;
  }

  /** buffers for a pane of `rows` and `cols`, every instance zero sized; null when the context is lost */
  paneBuffers(rows: number, cols: number, previous: PaneBuffers | null): PaneBuffers | null {
    const p = this.programs;
    if (!p || this.dropped || this.suspended) return null;
    this.freePane(previous);
    const { gl } = this;
    const vaos = {} as Record<Pass, WebGLVertexArrayObject>, buffers = {} as Record<Pass, WebGLBuffer>;
    const lengths = {} as Record<Pass, Uint32Array>;
    for (const pass of PASSES) {
      lengths[pass] = new Uint32Array(rows + 1);
      const buffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, (rows + 1) * cols * PER_CELL[pass] * FLOATS[pass] * 4, gl.DYNAMIC_DRAW);
      buffers[pass] = buffer;
      vaos[pass] = instanced(gl, p.quad, buffer, ATTRIBUTES[pass]);
    }
    // one texel a slot: float texels are read with texelFetch, so they need no filtering extension
    const places = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, places);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, rows + 1, 1);
    for (const param of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, param, gl.NEAREST);
    gl.activeTexture(gl.TEXTURE0);
    return { rows, cols, generation: this.generation, vaos, buffers, lengths, places };
  }

  /** Each slot has a top, height and vertical clip interval. */
  placeRows(pane: PaneBuffers, places: Float32Array): void {
    if (!this.programs || pane.generation !== this.generation) return;
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, pane.places);
    // Atlas uploads premultiply pixels. All four components here are independent coordinates.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, pane.rows + 1, 1, gl.RGBA, gl.FLOAT, places);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Clear the old tail when a slot shrinks, since drawing a later slot also draws every slot before it. */
  writeRow(pane: PaneBuffers, pass: Pass, slot: number, data: Float32Array, used: number): void {
    if (!this.programs || pane.generation !== this.generation) return;
    const lengths = pane.lengths[pass];
    const previous = lengths[slot]!;
    if (used === 0 && previous === 0) return;
    if (used < previous) data.fill(0, used, previous);
    lengths[slot] = used;
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, pane.buffers[pass]);
    gl.bufferSubData(gl.ARRAY_BUFFER, slot * pane.cols * PER_CELL[pass] * FLOATS[pass] * 4, data, 0, Math.max(used, previous));
  }

  /** gives a pane's buffers back (its layer went, or it grew) */
  freePane(pane: PaneBuffers | null): void {
    if (!pane || pane.generation !== this.generation || !this.programs) return;
    const { gl } = this;
    for (const pass of PASSES) {
      gl.deleteVertexArray(pane.vaos[pass]);
      gl.deleteBuffer(pane.buffers[pass]);
    }
    gl.deleteTexture(pane.places);
  }

  private scissor(box: Box): void {
    const { gl, canvas } = this;
    gl.enable(gl.SCISSOR_TEST);
    // the backdrop's boxes count from its top left, GL's from its bottom left
    gl.scissor(box.x, canvas.height - box.y - box.height, Math.max(0, box.width), Math.max(0, box.height));
  }

  /**
   * draws `pane`'s rows on the backdrop: the pane's picture is `area` (its row over the first included), cut to `clip`,
   * the pane's own box. False when the context is lost
   */
  drawPane(pane: PaneBuffers, area: Box, clip: Box): boolean {
    const p = this.programs;
    if (!p || this.dropped || this.suspended || pane.generation !== this.generation || area.width < 1 || area.height < 1) return false;
    const { gl, canvas } = this;
    this.scissor(clip);
    const { width, height } = area;
    gl.viewport(area.x, canvas.height - area.y - height, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, pane.places);
    gl.activeTexture(gl.TEXTURE0);
    for (const pass of PASSES) {
      const lengths = pane.lengths[pass];
      let last = pane.rows;
      while (last >= 0 && lengths[last] === 0) last--;
      if (last < 0) continue;
      const perSlot = pane.cols * PER_CELL[pass];
      const count = last * perSlot + lengths[last]! / FLOATS[pass];
      if (pass === "glyphs") {
        gl.useProgram(p.glyph);
        gl.uniform2f(p.glyphSize, width, height);
        gl.uniform2f(p.atlasSize, p.atlas.width, p.atlas.height);
        gl.uniform1i(p.darkInk, p.atlas.darkInk ? 1 : 0);
        gl.uniform1i(p.glyphPlaces, 1);
        gl.uniform1i(p.glyphPerSlot, perSlot);
        gl.bindTexture(gl.TEXTURE_2D, p.atlas.texture);
        gl.uniform1i(p.atlasUnit, 0);
      } else {
        gl.useProgram(p.rect);
        gl.uniform2f(p.rectSize, width, height);
        gl.uniform1i(p.rectPlaces, 1);
        gl.uniform1i(p.rectPerSlot, perSlot);
      }
      gl.bindVertexArray(pane.vaos[pass]);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }
    gl.bindVertexArray(null);
    return true;
  }

  /** for browser scripts: lose the context on purpose (resolved once the loss was handled), and give it back */
  loseForTest(): Promise<void> {
    if (!this.loseContext) return Promise.reject(new Error("WEBGL_lose_context is not available"));
    // resolved in the task after the loss event: a context lets itself be restored only once that event's dispatch ended
    const lost = new Promise<void>((resolve) => this.canvas.addEventListener("webglcontextlost", () => {
      const next = new MessageChannel();
      next.port1.onmessage = () => { next.port1.close(); resolve(); };
      next.port2.postMessage(null);
    }, { once: true }));
    this.loseContext?.loseContext();
    return lost;
  }
  /** resolved once the context came back and the panes drew again, or the page dropped to DOM instead */
  restoreForTest(): Promise<void> {
    if (!this.loseContext) return Promise.reject(new Error("WEBGL_lose_context is not available"));
    const settled = new Promise<void>((resolve) => {
      const done = (): void => { stopRepaint(); stopDrop(); stopRestore(); resolve(); };
      const stopRepaint = this.onRepaint(done);
      const stopDrop = this.onDrop(done);
      const stopRestore = this.onRestore(done);
    });
    this.loseContext?.restoreContext();
    return settled;
  }

  private suspend(reason: string): void {
    if (this.dropped || this.suspended) return;
    this.suspended = true;
    console.warn(`WebGL2 text layer: ${reason}; temporarily drawing with DOM until the context restores`);
    if (this.restoreTimer !== null) clearTimeout(this.restoreTimer);
    this.restoreTimer = null;
    this.cancelShrink();
    if (this.composeFrame !== 0) cancelAnimationFrame(this.composeFrame);
    this.composeFrame = 0;
    // keep the canvas attached (1×1, hidden) so `webglcontextrestored` can still fire and recover WebGL2
    this.shrunk = true;
    if (this.canvas.width !== 1) this.canvas.width = 1;
    if (this.canvas.height !== 1) this.canvas.height = 1;
    this.canvas.hidden = true;
    this.container?.removeAttribute("data-backdrop");
    this.container?.removeAttribute("data-backdrop-lost");
    for (const listener of [...this.suspendListeners]) listener();
  }

  private drop(reason: string): void {
    if (this.dropped) return;
    this.dropped = true;
    this.suspended = false;
    console.warn(`WebGL2 text layer: ${reason}; the page draws its terminals with DOM until it reloads`);
    if (this.restoreTimer !== null) clearTimeout(this.restoreTimer);
    this.restoreTimer = null;
    this.cancelShrink();
    // the frames take their own background again, and no stale text is left under the DOM rows that draw now
    this.sizer?.disconnect();
    this.canvas.remove();
    this.container?.removeAttribute("data-backdrop");
    this.container?.removeAttribute("data-backdrop-lost");
    this.scale?.removeEventListener("change", this.scaleChanged);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    if (this.composeFrame !== 0) cancelAnimationFrame(this.composeFrame);
    this.composeFrame = 0;
    for (const listener of [...this.dropListeners]) listener();
  }
}

let host: GlHost | null | undefined;

/** the page's host, made on first use; null while suspended or dropped to DOM */
export function glHost(): GlHost | null {
  if (host === undefined) host = GlHost.create();
  return host && !host.dropped && !host.suspended ? host : null;
}

/** whether the page had a host and dropped (or temporarily suspended) it to DOM due to context loss */
export function hostDropped(): boolean {
  return host?.dropped === true || host?.suspended === true;
}

function storedRenderer(): string | null {
  try { return localStorage.getItem(RENDERER_KEY); } catch { return null; }
}

function lostThisSession(): boolean {
  try { return sessionStorage.getItem(LOST_KEY) !== null; } catch { return false; }
}

/** the GPU's name, read once from a context made for that alone and given back: Auto makes no host where it draws DOM */
let gpu: GpuProbe | undefined;
/** Auto watches the page's host for repeated loss once */
let watchingLoss = false;
function pageGpu(): GpuProbe {
  if (gpu !== undefined) return gpu;
  // the attributes the host's context asks for, so the browser picks the GPU the host will draw on
  const gl = typeof document === "undefined" ? null : document.createElement("canvas").getContext("webgl2", CONTEXT);
  gpu = probeGpu(gl);
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return gpu;
}

/**
 * The text layer a terminal asks for: `?renderer=` in the address, else Settings > Terminal's choice, else Auto (WebGL2
 * on a desktop with a real GPU, rendererPick.ts). A page asking for WebGL2 also gets the context-loss hooks scripts use;
 * under Auto, a context lost again and again keeps this session on DOM.
 */
export function pageRenderer(): AutoPick {
  if (typeof location === "undefined") return { kind: "dom" };
  // this tab's Settings choice, else (before Settings loaded) the stored one
  const here = settingsRenderer();
  const forced = forcedRenderer(location.search, here !== null ? JSON.stringify(here) : storedRenderer());
  if (forced === "dom") return { kind: "dom" };
  let pick: AutoPick = { kind: "webgl2" };
  if (forced === null) {
    const desktop = typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches;
    const lost = lostThisSession();
    // a phone, or a session that lost its context, never makes a context to look
    pick = autoRenderer(!desktop || lost ? { renderer: null } : pageGpu(), { desktop, lost });
    if (pick.kind === "dom") return pick;
  }
  // asked for even where no host can draw: the renderer then draws with DOM and names why (renderer.ts)
  const page = glHost();
  if (page) {
    if (forced === null && !watchingLoss) {
      watchingLoss = true;
      page.onDrop(() => {
        if (!page.lostRepeatedly) return;
        try { sessionStorage.setItem(LOST_KEY, "1"); } catch { /* private mode: the page's own drop holds until it reloads */ }
      });
    }
    (globalThis as { ovisRendererTest?: unknown }).ovisRendererTest ??= { lose: () => page.loseForTest(), restore: () => page.restoreForTest(), stats: () => ({ ...page.counts }), clearAtlas: () => page.atlas?.clear(), refuseGlyph: (text: string) => page.atlas?.refuseForTest(text) };
  }
  return pick;
}
