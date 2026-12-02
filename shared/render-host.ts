/**
 * The render host: the page an agent wrote (a report, a chart) is drawn in a frame of this page, under its own policy
 * (shared/web-policy.ts pagePolicy, sandboxed, no connect-src), never the app's. The app posts the page to it
 * (src/components/RelayRenderedPage.tsx). app.ovis.sh serves it at each PC's `/s/<id>/~render`
 * (scripts/shell-build.ts), and so does the desktop app's own server for its window's PC pages (server/static.ts).
 */
export const RENDER_HOST_PATH = /^\/s\/[0-9a-f]{32}\/~render$/;

/** The same address as a Pages path (`_redirects`, `_headers`). */
export const RENDER_PATH = "/s/:id/~render";

export const RENDER_HOST_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Ovis</title></head><body><script>
function render(event) {
  if (event.source !== parent || event.data?.type !== "ovis-render" || typeof event.data.html !== "string") return;
  removeEventListener("message", render);
  if (event.data.scripts !== true) {
    // The page's scripts are off until the person asks for them: it is drawn in a frame of its own that runs
    // none. That frame keeps this document's policy, so the page's styles, pictures and fonts draw as they do
    // with scripts.
    const page = document.createElement("iframe");
    page.setAttribute("sandbox", "");
    page.srcdoc = event.data.html;
    page.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
    document.body.replaceChildren(page);
    return;
  }
  document.open();
  document.write(event.data.html);
  document.close();
}
addEventListener("message", render);
parent.postMessage({ type: "ovis-render-ready" }, "*");
</script></body></html>`;
