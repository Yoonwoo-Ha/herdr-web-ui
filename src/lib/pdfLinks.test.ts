import { expect, test } from "bun:test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

import { pageLinks } from "./pdfLinks.ts";

/** A two-page 200x400 PDF whose first page links to a site, to page 2, and to a script address. */
function linkedPdf(): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 400] /Annots [5 0 R 6 0 R 7 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 400] >>",
    "<< /Type /Annot /Subtype /Link /Rect [20 360 120 380] /A << /S /URI /URI (https://example.com/a) >> >>",
    "<< /Type /Annot /Subtype /Link /Rect [20 300 60 320] /Dest [4 0 R /Fit] >>",
    "<< /Type /Annot /Subtype /Link /Rect [20 200 60 220] /A << /S /URI /URI (javascript:alert(1)) >> >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

test("a PDF page's links become boxes over the page, and only web and mail addresses open", async () => {
  const task = getDocument({ data: linkedPdf() });
  const doc = await task.promise;
  try {
    const links = await pageLinks(doc, await doc.getPage(1));
    expect(links).toHaveLength(2);
    const [site, internal] = links;
    expect(site?.target).toEqual({ url: "https://example.com/a" });
    // PDF y runs up from the bottom; the box is measured from the top, in page widths
    expect(site?.left).toBeCloseTo(20 / 200);
    expect(site?.top).toBeCloseTo((400 - 380) / 200);
    expect(site?.width).toBeCloseTo(100 / 200);
    expect(site?.height).toBeCloseTo(20 / 200);
    expect(internal?.target).toEqual({ page: 1 });
    expect(await pageLinks(doc, await doc.getPage(2))).toEqual([]);
  } finally {
    await task.destroy();
  }
});
