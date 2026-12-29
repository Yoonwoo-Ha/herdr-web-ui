/** Where pdf.js reads a document (pdf.tsx). */
import "./pdf-old.ts";
import "./pdf-pictures.ts";
import "pdfjs-dist/legacy/build/pdf.worker.min.mjs";

// that a picture is too large, and left out, pdf.js tells the console alone
const { warn } = console;
console.warn = (...said: unknown[]) => {
  if (String(said[0]).includes("Image exceeded maximum allowed size")) postMessage({ leftOut: true });
  warn.apply(console, said);
};
