import { join } from "node:path";

export const DEMO_PREFIX = "/herdr-web-ui/demo/app/";

export interface ServeDemoOptions {
  readonly prefix?: string;
  /** Optional custom handler invoked before static file lookup; return null/undefined to fall through. */
  readonly handle?: (request: Request, url: URL) => Response | null | undefined | Promise<Response | null | undefined>;
}

/**
 * Serves the files of `dir` on 127.0.0.1 at a free port, under `prefix` as the site serves the
 * demo: a path ending in "/" gets its index.html, and a path that does not decode or that would
 * leave `dir` is refused. A script that needs to answer a request itself can use `handle`
 * rather than duplicating the static file server (`scripts/conventions.test.ts` lists the exceptions).
 */
export function serveDemo(dir: string, options: ServeDemoOptions = {}): ReturnType<typeof Bun.serve> {
  const { prefix = DEMO_PREFIX, handle } = options;
  return Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url);
    if (handle) {
      const handled = await handle(request, url);
      if (handled) return handled;
    }
    const path = url.pathname;
    if (!path.startsWith(prefix)) return new Response("not found", { status: 404 });
    let file: string;
    try { file = decodeURIComponent(path.slice(prefix.length)); }
    catch { return new Response("bad path", { status: 400 }); }
    if (!file || file.endsWith("/")) file += "index.html";
    if (file.split("/").includes("..") || file.includes("\\")) return new Response("bad path", { status: 400 });
    const body = Bun.file(join(dir, file));
    if (!(await body.exists())) return new Response("not found", { status: 404 });
    return new Response(body);
  } });
}
