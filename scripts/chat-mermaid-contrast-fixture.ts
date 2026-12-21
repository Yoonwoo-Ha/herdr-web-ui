import { renderMermaid } from "../apps/web/src/lib/mermaid.ts";
import { mermaidThemeVariables } from "../apps/web/src/lib/mermaidTheme.ts";

/** One palette's custom properties, as apps/web/src/styles.css sets them. */
export interface ChartPalette { readonly name: string; readonly dark: boolean; readonly colors: Readonly<Record<string, string>> }
export interface ChartLabel { readonly kind: string; readonly text: string; readonly ink: readonly number[]; readonly box: readonly [number, number, number, number] }
export interface LabelContrast { readonly kind: string; readonly text: string; readonly contrast: number }

declare global {
  interface Window {
    chartQA: {
      draw: (palette: ChartPalette, charts: Readonly<Record<string, string>>) => Promise<ChartLabel[]>;
      hideWords: () => void;
      measure: (shown: string, bare: string, labels: readonly ChartLabel[]) => Promise<LabelContrast[]>;
    };
  }
}

const root = document.getElementById("root")!;

/** A label's own color with the opacity of everything around it, as `r, g, b, alpha`. */
function ink(element: Element, svg: Element): number[] {
  const style = getComputedStyle(element);
  const svgText = element instanceof SVGElement;
  const [r = 0, g = 0, b = 0, alpha = 1] = (svgText ? style.fill : style.color).match(/[\d.]+/g)?.map(Number) ?? [];
  let opacity = alpha * (svgText ? Number(style.fillOpacity) : 1);
  for (let node: Element | null = element; node !== null && node !== svg.parentElement; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
  return [r, g, b, opacity];
}

function labels(kind: string, svg: Element): ChartLabel[] {
  const found: ChartLabel[] = [];
  const words = document.createTreeWalker(svg, NodeFilter.SHOW_TEXT);
  while (words.nextNode()) {
    const element = words.currentNode.parentElement!;
    const text = words.currentNode.textContent!.trim();
    if (text === "" || element.closest("style, title, desc, defs") !== null || getComputedStyle(element).visibility !== "visible") continue;
    const range = document.createRange();
    range.selectNodeContents(words.currentNode);
    const { x, y, width, height } = range.getBoundingClientRect();
    if (width >= 1 && height >= 1) found.push({ kind, text, ink: ink(element, svg), box: [x + scrollX, y + scrollY, width, height] });
  }
  return found;
}

const luminance = (color: readonly number[]): number => {
  const [r, g, b] = color.map((channel) => channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

window.chartQA = {
  async draw(palette, charts) {
    const theme = mermaidThemeVariables((property) => palette.colors[property] ?? "", palette.dark);
    document.body.style.cssText = `margin: 0; background: ${palette.colors["--surface-card"]}; color: ${palette.colors["--text"]}`;
    root.style.cssText = "display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; align-items: start";
    root.replaceChildren();
    for (const source of Object.values(charts)) {
      const chart = document.createElement("div");
      chart.innerHTML = await renderMermaid(source, theme, palette.name);
      chart.querySelector("svg")!.style.cssText = "max-width: 100%; max-height: 300px";
      root.append(chart);
    }
    return [...root.children].flatMap((chart, index) => labels(Object.keys(charts)[index]!, chart.querySelector("svg")!));
  },
  hideWords() {
    // on the element itself: a chart's own stylesheet has !important colors
    for (const word of root.querySelectorAll<HTMLElement | SVGElement>("svg text, svg text *, svg foreignObject *")) {
      for (const property of ["color", "fill"]) word.style.setProperty(property, "transparent", "important");
    }
  },
  // the page with its words and without them: where the two differ is a letter, and what is left there is its ground
  async measure(shown, bare, drawn) {
    const [words, ground] = await Promise.all([shown, bare].map(async (png) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d", { willReadFrequently: true })!;
      canvas.drawImage(image, 0, 0);
      return canvas;
    })) as [OffscreenCanvasRenderingContext2D, OffscreenCanvasRenderingContext2D];
    return drawn.map(({ kind, text, ink: [r, g, b, alpha], box: [x, y, width, height] }) => {
      const area = [Math.floor(x), Math.floor(y), Math.ceil(width), Math.ceil(height)] as const;
      const [letters, under] = [words.getImageData(...area).data, ground.getImageData(...area).data];
      const grounds = new Map<string, number>();
      for (let at = 0; at < under.length; at += 4) {
        if (letters[at] === under[at] && letters[at + 1] === under[at + 1] && letters[at + 2] === under[at + 2]) continue;
        const color = under.subarray(at, at + 3).join();
        grounds.set(color, (grounds.get(color) ?? 0) + 1);
      }
      if (grounds.size === 0) return { kind, text, contrast: 1 };
      // a line that crosses a label is not its ground; two fills that share it both are
      const most = Math.max(...grounds.values());
      const ratios = [...grounds].filter(([, count]) => count >= most / 3).map(([color]) => {
        const back = color.split(",").map(Number);
        const seen = [r!, g!, b!].map((channel, index) => channel * alpha! + back[index]! * (1 - alpha!));
        const [low, high] = [luminance(seen), luminance(back)].sort((one, other) => one - other) as [number, number];
        return (high + 0.05) / (low + 0.05);
      });
      return { kind, text, contrast: Math.min(...ratios) };
    });
  },
};
