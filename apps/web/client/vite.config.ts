import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, minifySync, type Plugin } from "vite";
import { ONE_SIDED } from "./one-sided.ts";
import { styleParts } from "./style-parts.ts";
import { turning } from "./turning.ts";

/**
 * Asks for a file of a link ahead. Safari before 17 knows no modulepreload and takes a preload for it, as Vite does for its own; so nothing in the entry stands in for it.
 * There it turns the page's own modulepreloads too, once all of the page is read: the hosted shell names what reaches a PC with them (scripts/next-shell-build.ts).
 */
const AHEAD = `const knows = document.createElement("link").relList.supports("modulepreload"), ahead = (link) => { link.as = "script"; link.crossOrigin = ""; link.rel = knows ? "modulepreload" : "preload"; };
if (!knows) document.onreadystatechange = () => { for (const link of document.querySelectorAll("link[rel=modulepreload]")) ahead(link); };\n`;
/**
 * Light from the first picture on, where followTheme in settings.ts and own-theme.ts will say so: the page is dark until the entry is here. The browser waits for this as it does for the style.
 * The colours of another theme than Codex and the words of the page's language (words.ts) come beside the entry: the page names all of them.
 */
const KEPT = `{
  const kept = (name) => { try { return JSON.parse(localStorage["ovis:" + name]) || {}; } catch { return {}; } };
  const all = kept("settings"), old = all.palette && !all.theme && !all.darkTheme && !all.lightTheme;
  const side = old || all.theme === "dark" || (all.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
  const own = kept("custom-themes")[side], row = kept("custom-theme-rows")[side], name = kept("themes")[side + "Theme"] || all[side + "Theme"] || all.palette;
  if ((own && row && row.id === "custom:" + own ? row.mode : ${JSON.stringify(ONE_SIDED)}[name] || side) === "light") document.documentElement.dataset.theme = "light";
  if (name ? name !== "codex" : Object.keys(all).length) document.querySelector("link[rel=palettes]").rel = "preload";
  const words = [...document.querySelectorAll("link[rel=words]")], language = /^(?:en|ko|ja|zh)$/.test(all.language) ? all.language : (/(?:^|,)(en|ko|ja|zh)\\b/i.exec(navigator.languages) || ["", "en"])[1].toLowerCase();
  ahead(words.find((link) => link.hreflang === language));
}\n`;
/**
 * What draws a chat or a terminal is no part of the entry. A page that opens at one asks for it by itself, beside the
 * entry: a question is not to wait for one after the other. The page names those files, so public/sw.js keeps them with
 * it, and a script asks for them, a file of its own because a PC lets no other run (`script-src` in
 * apps/host/routes/static.ts). It is not `async`: Safari runs such a one only after the entry. It takes the others out:
 * Vite asks for no part ahead that a link names already, and the first tap on a terminal would wait for one of them
 * after the other.
 */
const EARLY = `const at = /\\/pane\\/[^/]+(\\/terminal)?$/.exec(location.pathname + location.hash), face = at && (at[1] ? "terminal" : "chat");
for (const link of document.querySelectorAll("link[rel~=chat], link[rel~=terminal]")) if (link.relList.contains(face)) ahead(link); else link.remove();
const rest = document.querySelector("link[data-rest]");
if (rest && /\\/(?:settings|new|pane)(?:\\/|$)/.test(location.pathname + location.hash)) rest.rel = "preload";
`;
let base = "";
const facesEarly: Plugin = {
  name: "next-faces-early", apply: "build",
  // the hosted shell and the phone apps have it elsewhere (scripts/next-shell-build.ts)
  configResolved(config) { base = config.base; },
  buildStart() {
    const { code, errors } = minifySync("early.js", AHEAD + KEPT + EARLY, { compress: { target: "safari14" } });
    if (errors.length) throw new Error(`the early script: ${errors.map(({ message }) => message).join()}`);
    this.emitFile({ type: "asset", name: "early.js", source: code });
  },
  transformIndexHtml: { order: "post", handler(html, { bundle, path }) {
    const files = Object.values(bundle!), parts = files.filter((file) => file.type === "chunk");
    const partOf = (path: string) => parts.find(({ facadeModuleId }) => facadeModuleId?.endsWith(`/apps/web/client/${path}`)), assetOf = (name: string) => files.find((file) => file.type === "asset" && file.names.includes(name))?.fileName;
    // where no PC is known yet there is nothing to show of one (first.html)
    const faces = path.endsWith("/first.html") ? [] : ["chat", "terminal"].map((name) => ({ name, part: partOf(`${name}/face.tsx`) })), early = assetOf("early.js"), palettes = assetOf("palettes.css");
    if (!faces.every(({ part }) => part) || !early || !palettes) throw new Error("apps/web/client/chat/face.tsx, apps/web/client/terminal/face.tsx or apps/web/client/palettes.css is no part of its own any more");
    const languages = parts.flatMap(({ fileName, facadeModuleId }) => { const language = /\/apps\/web\/client\/words\/(\w+)\.ts$/.exec(facadeModuleId ?? "")?.[1]; return language ? [[fileName, { rel: "words", hreflang: language }] as const] : []; });
    // a file that both faces need stands there once: public/sw.js keeps none of a page that names one twice
    const rels = new Map<string, string>();
    for (const { name, part } of faces) for (const file of [part!.fileName, ...part!.imports]) if (!html.includes(file)) rels.set(file, rels.has(file) ? `${rels.get(file)} ${name}` : name);
    const links = [[palettes, { rel: "palettes", as: "fetch" }] as const, ...languages, ...[...rels].map(([file, rel]) => [file, { rel }] as const)];
    const tags = [...links.map(([file, attrs]) => ({ tag: "link", attrs: { ...attrs, href: `${base}${file}` } })), { tag: "script", attrs: { src: `${base}${early}` } }].map((tag) => ({ ...tag, injectTo: "head-prepend" as const }));
    // what is written there for whoever reads it is nothing to wait for
    return { html: html.replace(/\s*<!--.*?-->/gs, ""), tags };
  } },
};

/**
 * All style but the entry's own comes as text, within the part that needs it. While a file of style is on its way that was asked for
 * later, Safari draws nothing that is new on the page: a chat somebody opened would wait for the letters of the terminals.
 */
const styleWithin: Plugin = {
  name: "next-style-within", apply: "build", enforce: "pre",
  resolveId: { filter: { id: { include: /\.css$/, exclude: /^\.\/style\.css$/ } }, async handler(name, importer) {
    const file = await this.resolve(name, importer, { skipSelf: true });
    return file && `\0${file.id}.js`;
  } },
  load: { filter: { id: /^\0.+\.css\.js$/ }, handler(id) {
    const [style, settings] = [`${id.slice(1, -3)}?inline`, `${import.meta.dirname}/settings.ts`].map((file) => JSON.stringify(file));
    return `import css from ${style}; import { addStyle } from ${settings}; addStyle(css);`;
  } },
};

/**
 * The page begins with the style of what it can draw by then, and names the rest of it (style-parts.ts). What a part draws that is loaded
 * later waits for that by `later`; a small one that is no screen, whose file is a `.ts`, waits for nothing, so what it names is there too.
 */
const styleOfFirst: Plugin = {
  name: "next-style-of-first", apply: "build", enforce: "post",
  // once the page and its files have their names
  generateBundle: { order: "post", handler(_options, bundle) {
    // the first page of the hosted shell, which is built by itself and small, keeps its style in one
    if ("first.html" in bundle) return;
    const page = bundle["index.html"], [, at] = /<link rel="stylesheet"[^>]* href="([^"]+)"/.exec(page?.type === "asset" ? String(page.source) : "") ?? [], name = at && Object.keys(bundle).find((file) => at.endsWith(`/${file}`)), whole = name && bundle[name];
    if (page?.type !== "asset" || !whole || whole.type !== "asset") throw new Error("the page of apps/web/client names no style of its own any more");
    const drawing = new Set(Object.values(bundle).flatMap((file) => file.type === "chunk" && (file.isEntry || (file.isDynamicEntry && /\/apps\/web\/client\/[^?]+\.ts$/.test(file.facadeModuleId ?? "") && /\bclass(?:Name|List)\b/.test(file.code))) ? file.fileName : []));
    // with what they cannot run without
    for (const file of drawing) { const part = bundle[file]; if (part?.type === "chunk") for (const other of part.imports) drawing.add(other); }
    const code = [...drawing].flatMap((file) => { const part = bundle[file]; return part?.type === "chunk" ? part.code : []; });
    const { first, rest } = styleParts(String(whole.source), code.join("\n"), String(page.source));
    const [start, more] = [["start.css", first], ["rest.css", rest]].map(([name, source]) => `${base}${this.getFileName(this.emitFile({ type: "asset", name: name!, source: source! }))}`);
    delete bundle[name];
    page.source = String(page.source).replace(at, start!).replace(/<head>\n?/, (head) => `${head}    <link rel="rest" data-rest as="fetch" href="${more}">\n`);
    // what comes later lists the style of the page among its files, which is here by then (bring.ts); public/sw.js would look for one of that name
    for (const file of Object.values(bundle)) if (file.type === "chunk") file.code = file.code.replaceAll(name.replace(/^.*(?=assets\/)/, ""), "");
  } },
};

/** Vite brings the files of a part beside it and lets it fail with them. Here it waits for them (bring.ts). */
const partsWhole: Plugin = {
  name: "next-parts-whole", apply: "build", enforce: "pre",
  // Vite takes a `then` right behind an `import()` in with it, and what that does where the part does not come would never hear of files that did not.
  // One that only takes a name out of the part has nothing to do then, and stays: the bundler sees by it what of the part is needed
  transform: { filter: { id: /\/apps\/web\/(?:client|bridge)\/[^?]+\.tsx?$/, code: /import\("[^"]+"\)\.then\(/ }, handler: (code) => ({ code: code.replace(/import\("[^"]+"\)(?=\.then\()(?!\.then\((\w+) => \1\.\w+\))/g, "Promise.resolve($&)"), map: null }) },
  load: { filter: { id: /^\0vite\/preload-helper\.js$/ }, handler: () => `import { bring } from ${JSON.stringify(`${import.meta.dirname}/bring.ts`)}; export const __vitePreload = (load, files = []) => bring(load, files.map((file) => ${JSON.stringify(base)} + file));` },
};

/** A sign of lucide's has a name, and each of its lines a `key`, which React asks for only while one develops; and what draws them can do much that none here asks for. All that would be two and a half kilobytes before the first picture. */
const plainSigns: Plugin = {
  name: "next-plain-signs", apply: "build", enforce: "pre",
  resolveId: { filter: { id: /\/createLucideIcon\.mjs$/ }, handler: () => `${import.meta.dirname}/sign.ts` },
  transform: { filter: { id: /lucide-react\/dist\/esm\/icons\// }, handler: (code) => ({ code: code.replace(/,\s*key: "[^"]*"|\bname: "[^"]*",\s*size: 24,/g, ""), map: null }) },
};

/** To make a shape does nothing else, which the bundler cannot know: those that only a PC reads would all come before the first picture. */
const shapesAlone: Plugin = {
  name: "next-shapes-alone", apply: "build", enforce: "pre",
  transform: { filter: { id: /\/packages\/wire\/\w+\.ts$/ }, handler: (code) => ({ code: code.replace(/\bz(?:\.\w+)+\(/g, "/* @__PURE__ */ $&"), map: null }) },
};

/** What pdf.js asks for by its own names while it reads a document (box/pdf.tsx): what draws scanned pages, and what tells the letters of Korean, Chinese and Japanese fonts. They keep those names, under that of their version: a browser keeps for a year what it has of a name. */
const pdfFiles = (): Plugin => {
  const own = createRequire(import.meta.url).resolve("pdfjs-dist/package.json"), library = dirname(own), { version } = JSON.parse(readFileSync(own, "utf8")) as { version: string }, files = new Map<string, string>();
  for (const [folder, wanted] of [["wasm", /^(?:jbig2|openjpeg)/], ["cmaps", /\.bcmap$/]] as const) for (const name of readdirSync(join(library, folder))) if (wanted.test(name)) files.set(`assets/pdfjs-${version}/${name}`, join(library, folder, name));
  return {
    name: "next-pdf-files",
    generateBundle() { for (const [fileName, path] of files) this.emitFile({ type: "asset", fileName, source: readFileSync(path) }); },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = files.get(request.url?.split("?")[0]?.replace(/^.*(?=assets\/pdfjs-)/, "") ?? "");
        if (path === undefined) { next(); return; }
        response.setHeader("content-type", path.endsWith(".wasm") ? "application/wasm" : path.endsWith(".js") ? "text/javascript" : "application/octet-stream");
        response.end(readFileSync(path));
      });
    },
  };
};

/**
 * The new client, built into the old one's folder, whose files stand at /next while its page is that of the PC. `bun --bun vite apps/web/client`
 * shows it while it is written, on the terminals of the Ovis that runs on this PC (OVIS_URL names another).
 */
export default defineConfig({
  root: import.meta.dirname,
  base: "/next/",
  plugins: [styleWithin, tailwindcss(), turning, react(), pdfFiles(), facesEarly, styleOfFirst, partsWhole, plainSigns, shapesAlone],
  // the sign-in to an account again is the old host's
  server: { proxy: Object.fromEntries(["/v1", "/api/usage/login"].map((path) => [path, { target: process.env["OVIS_URL"] ?? "http://localhost:7317", changeOrigin: false, ws: true }])) },
  // the phones the apps can be put on today, from iOS 15 on, and the other browsers of that year
  build: {
    outDir: "../../../dist/next", emptyOutDir: true, target: ["es2021", "edge91", "firefox90", "chrome91", "safari15"],
    // Vite names no file of a part that is one alone, which has to come first too (bring.ts)
    modulePreload: { polyfill: false, resolveDependencies: (file, files, { hostType }) => hostType === "js" && files.length === 0 ? [file] : files },
  },
});
