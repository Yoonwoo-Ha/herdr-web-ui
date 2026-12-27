/**
 * The PDF viewer's worker (components/PdfView.tsx): the built-ins it needs that are newer than the oldest
 * Safari the app runs on (16.4, next/bridge/lib/builtins.ts), then pdf.js's legacy worker, which polyfills the rest.
 * A worker has no window, so the page's own builtins.ts does not reach it.
 */
import "../../../../next/bridge/lib/builtins.ts";
import "pdfjs-dist/legacy/build/pdf.worker.min.mjs";
