/**
 * The new client (next/client) as one more page of the hosted shell and the phone apps, at `/s/<server_id>/next/`, with
 * today's way to a PC handed in (next/bridge). Only a shell built with OVIS_NEXT_SHELL=1 has it. Its files join the
 * shell's own bundle, so that the worker, the headers and the apps treat them as they do the rest.
 */
import { join } from "node:path";
import { build, type HtmlTagDescriptor, type IndexHtmlTransformHook, type Plugin } from "vite";
import { accountMetas, NEXT_PAGE, SHELL_FILE_NAMES, SHELL_META } from "./shell-build.ts";
import { NEXT_META } from "../apps/web/src/lib/nextShell.ts";
import { NEXT_CHUNKS } from "../next/bridge/chunks.ts";

const CLIENT = join(import.meta.dirname, "../next/client");
const OWN = '<script type="module" src="./main.tsx"></script>', HEAD = "<head>\n", TITLE = "<title>";

/** next/client/index.html as this page: it starts with the way handed in, and an app is installed from it as from today's. */
export function nextIndexHtml(html: string, env: Record<string, string | undefined> = {}): string {
  for (const part of [OWN, HEAD, TITLE]) if (html.split(part).length !== 2) throw new Error(`next/client/index.html must hold exactly one ${part.trim()}`);
  return html.replace(OWN, '<script type="module" src="../bridge/main.ts"></script>')
    .replace(HEAD, () => `${HEAD}${[SHELL_META, ...accountMetas(env)].map((meta) => `    ${meta}\n`).join("")}`)
    .replace(TITLE, `<meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-title" content="Ovis" />
    <link rel="manifest" href="../manifest.webmanifest?v=2" crossorigin="use-credentials" />
    <link rel="icon" href="/favicon.ico?v=sheep2" sizes="32x32" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png?v=sheep2" />
    ${TITLE}`);
}

/**
 * What reaches a PC is loaded by the page and not with it, so that the list stands first. The page names it all the same:
 * it comes at the same time, and the worker keeps it with the page, which else could not reach a PC after a start without a network.
 */
const nameConnection: IndexHtmlTransformHook = (_html, { bundle, chunk }) => {
  const chunks = Object.values(bundle ?? {}).flatMap((file) => file.type === "chunk" ? file : []), of = (name: string): string[] => [name, ...chunks.find(({ fileName }) => fileName === name)?.imports.flatMap(of) ?? []];
  const connection = chunks.find(({ facadeModuleId }) => facadeModuleId?.replaceAll("\\", "/").endsWith("/next/bridge/pcs.ts"));
  if (!connection || !chunk) throw new Error("the new page's connection has no file of its own");
  // a file that the entry imports runs before it, and the client would start without the way that the entry hands in
  if (!chunk.moduleIds.some((id) => id.replaceAll("\\", "/").endsWith("/next/client/way.ts"))) throw new Error("the new page would read its way before that is handed in: next/client/way.ts is to stand in the entry itself (next/bridge/chunks.ts)");
  return [...new Set(of(connection.fileName))].filter((name) => !of(chunk.fileName).includes(name)).map((name): HtmlTagDescriptor => ({ tag: "link", attrs: { rel: "modulepreload", crossorigin: true, href: `/${name}` }, injectTo: "head" }));
};

interface Built { readonly type: "asset" | "chunk"; readonly fileName: string; readonly source?: string | Uint8Array; readonly code?: string }

export function nextShell(): Plugin {
  let files: readonly Built[] = [];
  return {
    name: "next-shell",
    apply: "build",
    async buildStart() {
      const built = await build({
        configFile: join(CLIENT, "vite.config.ts"), base: "/", publicDir: false, logLevel: "warn",
        plugins: [{ name: "next-shell-entry", transformIndexHtml: { order: "pre", handler: (html) => nextIndexHtml(html, process.env) } }, { name: "next-shell-connection", transformIndexHtml: { order: "post", handler: nameConnection } }],
        build: { write: false, rolldownOptions: { output: { ...SHELL_FILE_NAMES, codeSplitting: NEXT_CHUNKS } } }, worker: { rollupOptions: { output: SHELL_FILE_NAMES } },
      });
      files = ([built].flat() as { output: readonly Built[] }[]).flatMap(({ output }) => output);
    },
    // what both clients have, as the signs of a prompt, goes in once: a name is made from what is in the file
    generateBundle(_options, bundle) {
      for (const { fileName, code, source } of files) if (!(fileName in bundle)) this.emitFile({ type: "asset", fileName: fileName === "index.html" ? NEXT_PAGE : fileName, source: (code ?? source)! });
    },
    transformIndexHtml: { order: "post", handler: (html) => html.replace(HEAD, `${HEAD}    <meta name="${NEXT_META}" content="1" />\n`) },
  };
}
