/**
 * The hosted shell and the phone apps (apps/web/bridge/shell.vite.config.ts): the first page, where one signs in and finds a PC,
 * and beside it the page of a PC at `/s/<server_id>/next/`, with the way to it handed in (apps/web/bridge). The files of the
 * second join the bundle of the first, so that the worker, the headers and the apps treat them alike.
 */
import { join } from "node:path";
import { renameSync } from "node:fs";
import { build, type HtmlTagDescriptor, type IndexHtmlTransformHook, type Plugin } from "vite";
import { accountMetas, FIRST_PAGE, NEXT_PAGE, SHELL_FILE_NAMES, SHELL_META } from "./shell-build.ts";
import { BEFORE_MARK } from "./before-shell.ts";
import { NEXT_CHUNKS } from "../apps/web/bridge/chunks.ts";
import { NEXT_META } from "../apps/web/bridge/lib/nextShell.ts";

const CLIENT = join(import.meta.dirname, "../apps/web/client");
const OWN = '<script type="module" src="./main.tsx"></script>', FIRST = '<script type="module" src="../bridge/first.ts"></script>', HEAD = "<head>\n", MANIFEST = 'href="/manifest.webmanifest';

/** apps/web/client/index.html as this page: it starts with the way handed in, and an app is installed from it as from today's. */
export function nextIndexHtml(html: string, env: Record<string, string | undefined> = {}): string {
  const isFirst = html.includes(FIRST);
  for (const part of [isFirst ? FIRST : OWN, HEAD, MANIFEST]) if (html.split(part).length !== 2) throw new Error(`apps/web/client/index.html must hold exactly one ${part.trim()}`);
  return html.replace(OWN, '<script type="module" src="../bridge/main.ts"></script>')
    .replace(HEAD, () => `${HEAD}${[SHELL_META, `<meta name="ovis-door" content="1" />`, ...isFirst ? [`<meta name="${NEXT_META}" content="1" />`] : [], ...env["OVIS_BEFORE_SHELL"] ? [BEFORE_MARK] : [], ...accountMetas(env)].map((meta) => `    ${meta}\n`).join("")}`)
    // of the scope of its PC, or of the origin where none is known yet
    .replace(MANIFEST, `href="${isFirst ? "" : "../"}manifest.webmanifest`);
}

/**
 * What reaches a PC is loaded by the page and not with it, so that the list stands first. The page names it all the same:
 * it comes at the same time, and the worker keeps it with the page, which else could not reach a PC after a start without a network.
 */
const nameConnection: IndexHtmlTransformHook = (_html, { bundle, chunk }) => {
  const chunks = Object.values(bundle ?? {}).flatMap((file) => file.type === "chunk" ? file : []), of = (name: string): string[] => [name, ...chunks.find(({ fileName }) => fileName === name)?.imports.flatMap(of) ?? []];
  const connection = chunks.find(({ facadeModuleId }) => facadeModuleId?.replaceAll("\\", "/").endsWith("/apps/web/bridge/pcs.ts"));
  if (!connection || !chunk) throw new Error("the new page's connection has no file of its own");
  // a file that the entry imports runs before it, and the client would start without the way that the entry hands in
  if (!chunk.moduleIds.some((id) => id.replaceAll("\\", "/").endsWith("/apps/web/client/way.ts"))) throw new Error("the new page would read its way before that is handed in: apps/web/client/way.ts is to stand in the entry itself (apps/web/bridge/chunks.ts)");
  return [...new Set(of(connection.fileName))].filter((name) => !of(chunk.fileName).includes(name)).map((name): HtmlTagDescriptor => ({ tag: "link", attrs: { rel: "modulepreload", crossorigin: true, href: `/${name}` }, injectTo: "head" }));
};

interface Built { readonly type: "asset" | "chunk"; readonly fileName: string; readonly source?: string | Uint8Array; readonly code?: string }

const page = (html: string): string => nextIndexHtml(html, process.env);

export function nextShell(): Plugin {
  let files: readonly Built[] = [], version: unknown;
  return {
    name: "next-shell",
    apply: "build",
    // both pages are of one version
    configResolved({ define }) {
      version = define?.["__APP_VERSION__"];
      if (version === undefined) throw new Error("the new screens would not know which version of the app they are");
    },
    // each page has files of its own, as neither is to wait for what only the other starts with
    async buildStart() {
      const built = await build({
        configFile: join(CLIENT, "vite.config.ts"), base: "/", publicDir: false, logLevel: "warn", define: { __APP_VERSION__: version },
        plugins: [{ name: "next-shell-entry", transformIndexHtml: { order: "pre", handler: page } }, { name: "next-shell-connection", transformIndexHtml: { order: "post", handler: nameConnection } }],
        build: { write: false, rolldownOptions: { output: { ...SHELL_FILE_NAMES, codeSplitting: NEXT_CHUNKS } } }, worker: { rollupOptions: { output: SHELL_FILE_NAMES } },
      });
      files = ([built].flat() as { output: readonly Built[] }[]).flatMap(({ output }) => output);
    },
    transformIndexHtml: { order: "pre", handler: page },
    // what both pages have goes in once: a name is made from what is in the file
    generateBundle(_options, bundle) {
      for (const { fileName, code, source } of files) if (!(fileName in bundle)) this.emitFile({ type: "asset", fileName: fileName === "index.html" ? NEXT_PAGE : fileName, source: (code ?? source)! });
    },
    // under a name of its own the apps and Pages would not know it
    writeBundle({ dir }) { renameSync(join(dir!, FIRST_PAGE), join(dir!, "index.html")); },
  };
}
