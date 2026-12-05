import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";

/** A link on a page, its box in CSS pixels of the page at width 1 (scaled by the page's width). */
export interface PdfLink {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** an address to open, or the 0-based page an internal link goes to */
  readonly target: { readonly url: string } | { readonly page: number };
}

/** The page's link annotations, as boxes in fractions of the page's width. */
export async function pageLinks(doc: PDFDocumentProxy, page: PDFPageProxy): Promise<PdfLink[]> {
  const viewport = page.getViewport({ scale: 1 });
  const links: PdfLink[] = [];
  for (const annotation of await page.getAnnotations({ intent: "display" })) {
    if (annotation.subtype !== "Link" || !Array.isArray(annotation.rect)) continue;
    const target = await linkTarget(doc, annotation);
    if (target === null) continue;
    const [x1, y1, x2, y2] = annotation.rect as number[];
    const [ax, ay] = viewport.convertToViewportPoint(x1 ?? 0, y1 ?? 0) as [number, number];
    const [bx, by] = viewport.convertToViewportPoint(x2 ?? 0, y2 ?? 0) as [number, number];
    links.push({
      left: Math.min(ax, bx) / viewport.width,
      top: Math.min(ay, by) / viewport.width,
      width: Math.abs(bx - ax) / viewport.width,
      height: Math.abs(by - ay) / viewport.width,
      target,
    });
  }
  return links;
}

async function linkTarget(doc: PDFDocumentProxy, annotation: { url?: unknown; dest?: unknown }): Promise<PdfLink["target"] | null> {
  if (typeof annotation.url === "string" && /^(?:https?|mailto):/i.test(annotation.url)) return { url: annotation.url };
  const dest = typeof annotation.dest === "string" ? await doc.getDestination(annotation.dest) : annotation.dest;
  if (!Array.isArray(dest)) return null;
  const [ref] = dest as unknown[];
  if (typeof ref === "number") return { page: ref };
  if (ref && typeof ref === "object") {
    try { return { page: await doc.getPageIndex(ref as Parameters<PDFDocumentProxy["getPageIndex"]>[0]) }; } catch { return null; }
  }
  return null;
}
