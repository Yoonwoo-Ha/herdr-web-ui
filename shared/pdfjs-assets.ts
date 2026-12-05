/** Where the build puts pdf.js's image decoders, under the app's base: the viewer's `wasmUrl` (components/PdfView.tsx). */
export const PDFJS_WASM_DIR = "assets/pdfjs-wasm";

/** The decoders pdf.js's worker loads by these names from `wasmUrl`: JBIG2 and CCITT, and JPEG 2000. */
export const PDFJS_WASM_FILES = ["jbig2.wasm", "jbig2_nowasm_fallback.js", "openjpeg.wasm", "openjpeg_nowasm_fallback.js"] as const;
