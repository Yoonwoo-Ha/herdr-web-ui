/**
 * The hosted shell: the same client, built for a static host (Cloudflare Pages, app.ovis.sh)
 * instead of a PC's own server, `vite build --mode shell` -> dist-shell/. A phone that scanned a
 * pairing code opens it and reaches its PC through the Ovis relay (src/lib/relay/boot.ts).
 *
 * Each PC is its own app on that one origin, under `/s/<server_id>/`: an installed app's scope,
 * its service worker and so its push subscription are per PC (one PushSubscription per service
 * worker scope and VAPID key), so a second PC never takes the first one's alerts. The host has
 * no code of its own: `_redirects` answers every such path with the one index.html, the manifest
 * and the worker (200 rewrites, the address stays), and `_headers` carries the policy the PC's
 * server would send, derived from it (server/static.ts `shellContentSecurityPolicy`).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";
import { relayEndpoint } from "../shared/relay-offer.ts";
import { RENDER_HOST_HTML, RENDER_PATH } from "../shared/render-host.ts";
import { GLOBAL_RELAY, REGIONAL_APPS, REGIONAL_RELAYS } from "../shared/relay-regions.ts";
import { accountServiceOrigin, DEFAULT_ACCOUNT_SERVICE, IMMUTABLE_CACHE, KEPT_PATH, KEPT_SET_COOKIE, pagePolicy, REVALIDATE, SHELL_POLICY_FILES, shellContentSecurityPolicy } from "../shared/web-policy.ts";

export const SHELL_MODE = "shell";
export const SHELL_OUT_DIR = "dist-shell";

export const SHELL_META = '<meta name="ovis-shell" content="relay" />';

const MANIFEST_LINK = /<link rel="manifest" href="\/manifest\.webmanifest(\?[^"]*)?"/;

/**
 * The account metas the shell is built with: `ovis-account-service`, account.ovis.sh unless
 * OVIS_ACCOUNT_SERVICE_URL names another https origin (none when it is `off` or not https, and the
 * shell offers no sign-in), as on the PC's own pages; and `ovis-account-providers` from
 * OVIS_ACCOUNT_PROVIDERS (GitHub alone without it, until the service's own list answers).
 */
export function accountMetas(env: Record<string, string | undefined>): string[] {
  const origin = accountServiceOrigin(env["OVIS_ACCOUNT_SERVICE_URL"] ?? DEFAULT_ACCOUNT_SERVICE);
  if (origin === null) return [];
  const providers = (env["OVIS_ACCOUNT_PROVIDERS"] ?? "").split(",").map((name) => name.trim()).filter((name) => name === "github" || name === "google" || name === "apple");
  return [`<meta name="ovis-account-service" content="${origin}" />`, ...(providers.length > 0 ? [`<meta name="ovis-account-providers" content="${providers.join(",")}" />`] : [])];
}

/**
 * The relay meta the shell is built with: `ovis-relay` from OVIS_RELAY_URL, the self-hosted relay a
 * PC that names this copy as its app (OVIS_RELAY_APP_URL) holds typed codes on; none without it or
 * for one of Ovis's relays, whose PCs hold codes on the global one, where the shell looks without a
 * meta. A value the PC refuses (relayEndpoint) fails the build.
 */
export function relayMetas(env: Record<string, string | undefined>): string[] {
  const named = env["OVIS_RELAY_URL"];
  if (named === undefined) return [];
  let origin: string;
  try { origin = relayEndpoint(named, "wss:"); } catch (error) {
    throw new Error(`OVIS_RELAY_URL must be a wss origin such as wss://relay.example.com, not ${JSON.stringify(named)}`, { cause: error });
  }
  return origin === GLOBAL_RELAY || REGIONAL_RELAYS.includes(origin) ? [] : [`<meta name="ovis-relay" content="${origin}" />`];
}

/**
 * index.html as the shell: the meta that names the mode, and the manifest named relative to the
 * page, so a PC's page at `/s/<id>/` installs from `/s/<id>/manifest.webmanifest` (its own scope)
 * and the front page from `/manifest.webmanifest`.
 */
export function shellIndexHtml(html: string, env: Record<string, string | undefined> = {}): string {
  if (!MANIFEST_LINK.test(html)) throw new Error("index.html must link /manifest.webmanifest for the shell to make it relative");
  const linked = html.replace(MANIFEST_LINK, (_, query: string | undefined) => `<link rel="manifest" href="manifest.webmanifest${query ?? ""}"`);
  // first in <head>: the theme boot script (scripts/theme-bootstrap-build.ts) runs where it stands and reads the mode
  const head = /<head>\n?/.exec(linked);
  if (head === null) throw new Error("index.html must hold a <head>");
  const at = head.index + head[0].length;
  return `${linked.slice(0, at)}${[SHELL_META, ...accountMetas(env), ...relayMetas(env)].map((meta) => `    ${meta}\n`).join("")}${linked.slice(at)}`;
}

/**
 * The shell's manifest, from the app's: `id`, `start_url` and `scope` relative to the manifest's
 * own address, so at `/s/<id>/manifest.webmanifest` every PC is an app of its own scope (and the
 * front page, at `/manifest.webmanifest`, the origin's).
 */
export function shellManifest(manifest: string): string {
  return `${JSON.stringify({ ...JSON.parse(manifest) as Record<string, unknown>, id: "./", start_url: "./", scope: "./" }, null, 2)}\n`;
}

export const APP_ID = "sh.ovis.app";

/**
 * The certificates an Android app that may open `https://app.ovis.sh/s/` links is signed with:
 * Google Play's app signing key (Play Console, App integrity), which signs every copy Play
 * installs, and the upload key (the certificate in a bundle built for upload), which signs a
 * release build installed by hand.
 */
export const ANDROID_APP_FINGERPRINTS = [
  "7A:F3:97:1A:B8:7A:22:3B:A4:6D:58:13:89:ED:7A:EB:A9:31:3F:97:E5:A1:03:87:63:74:BE:CB:54:1C:1D:63",
  "BD:49:0B:C8:3D:3F:22:C8:55:9E:57:60:C4:7D:71:63:7D:34:22:92:95:82:C9:B4:05:E3:E6:79:AD:8E:29:C6",
];

const APPLE_TEAM_ID = "5987KT43TJ";
/** The iOS app as Apple names it in a Universal Link: the Apple team, then the bundle id. */
export const IOS_APP_ID = `${APPLE_TEAM_ID}.${APP_ID}`;

/**
 * The files that let the phone apps open a PC's page on app.ovis.sh (a pairing link tapped in a
 * message, or the camera reading the PC's QR code) instead of the browser: Android checks
 * `assetlinks.json` for the app's `autoVerify` link (app/android/app/src/main/AndroidManifest.xml),
 * iOS `apple-app-site-association` for an app whose Associated Domains name this host. Only a PC's
 * scope, `/s/`, is the app's: the front page stays the hosted shell's.
 */
export function appLinkFiles(): Record<string, string> {
  return {
    ".well-known/assetlinks.json": `${JSON.stringify([{
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: APP_ID, sha256_cert_fingerprints: ANDROID_APP_FINGERPRINTS },
    }], null, 2)}\n`,
    ".well-known/apple-app-site-association": `${JSON.stringify({ applinks: { details: [{ appIDs: [IOS_APP_ID], components: [{ "/": "/s/*" }] }] } }, null, 2)}\n`,
  };
}

/**
 * Where Pages serves render.html from: its extensionless address. A rewrite to `/render.html` is
 * answered with Pages' own 308 to `/render`, which leaves the render host's path and so its policy:
 * the shell's then refused render.html's inline script, and no page drew on app.ovis.sh.
 */
export const RENDER_DOCUMENT = "/render";

/**
 * Pages `_redirects`: a PC's scope is the shell, its manifest and its worker under its own path.
 * The first matching rule wins, so the files come before the scope's catch-all; a scope named
 * without its slash is sent to it, so the page's relative manifest resolves inside the scope.
 * Pages ignores the catch-all itself (a rewrite of a splat to /index.html would loop through its
 * html handling) and answers those paths with index.html as a single-page app.
 */
export function shellRedirects(): string {
  return [
    "# Each PC's app lives under its own scope, /s/<server_id>/ (scripts/shell-build.ts)",
    "/s/:id /s/:id/ 301",
    "/s/:id/manifest.webmanifest /manifest.webmanifest 200",
    "/s/:id/sw.js /sw.js 200",
    `${RENDER_PATH} ${RENDER_DOCUMENT} 200`,
    "/s/* /index.html 200",
    "",
  ].join("\n");
}

/**
 * The shell's two policies, as every host of it sends them (Pages `_headers`, and the regional copy's Caddy site and the
 * Android app that carries the shell, which both read them back from the `_headers` of the copy they serve):
 * `page` on every path, `render` alone on a PC's render host.
 */
export function shellPolicies(): { page: string; render: string } {
  return { page: shellContentSecurityPolicy(Object.values(REGIONAL_APPS)), render: pagePolicy(null) };
}

/**
 * Pages `_headers`: the shell's policy on everything, the render host's own policy on its path
 * (the first is detached there: Pages joins a header set twice with a comma), and the caching
 * rules the PC's server applies (server/static.ts): hashed assets for good, the shell, the worker
 * and the manifest revalidated on every load, under a PC's scope too. A hashed asset the deployment
 * lacks is a 404 (MISSING_ASSET_PAGE), never the page under the assets' year-long caching.
 */
export function shellHeaders(): string {
  const policies = shellPolicies();
  return [
    "# Derived from the PC server's policy: server/static.ts shellContentSecurityPolicy(Object.values(REGIONAL_APPS)) (scripts/shell-build.ts)",
    "/*",
    `  Content-Security-Policy: ${policies.page}`,
    "",
    // and render.html at its own address the same, so it never runs under the shell's policy
    ...[RENDER_PATH, RENDER_DOCUMENT].flatMap((path) => [path, "  ! Content-Security-Policy", `  Content-Security-Policy: ${policies.render}`, ""]),
    "/assets/*",
    `  Cache-Control: ${IMMUTABLE_CACHE}`,
    "",
    // the app links' files (appLinkFiles): apple-app-site-association has no extension
    "/.well-known/*",
    "  Content-Type: application/json",
    "",
    ...["/", "/index.html", "/sw.js", "/manifest.webmanifest", "/s/*"].flatMap((path) => [path, `  Cache-Control: ${REVALIDATE}`, ""]),
    // the mark that this browser held Ovis, from the host: a browser clearing the page's storage keeps it (src/lib/relay/keptStorage.ts)
    KEPT_PATH,
    `  Set-Cookie: ${KEPT_SET_COOKIE}`,
    "  Cache-Control: no-store",
    "",
  ].join("\n");
}

/**
 * `assets/404.html`: without a 404.html on its way up from the path, Pages answers a missing file
 * with index.html as a 200, and under /assets/ that page took the assets' year-long immutable caching.
 * A phone that asked for a file between two deployments then kept the page as that stylesheet or
 * script: the browser refuses it (nosniff), so the shell failed to load on every start, for a year.
 * With this page Pages answers 404, and drops any Cache-Control on a 404 for `no-store`, so the next
 * load asks again. Only /assets/ has it: every other path keeps the page as before.
 */
export const MISSING_ASSET_PAGE = "assets/404.html";

/**
 * The shell's hashed files are named with ten characters of their hash where the build's default has
 * eight, so none takes an address 0.5.8's shell served: a phone that got the page for one of those
 * (MISSING_ASSET_PAGE) keeps it for a year, and an unchanged file would otherwise keep its name.
 */
export const SHELL_FILE_NAMES = {
  entryFileNames: "assets/[name]-[hash:10].js",
  chunkFileNames: "assets/[name]-[hash:10].js",
  assetFileNames: "assets/[name]-[hash:10][extname]",
} as const;

export function shellCaddyfile(site: string, root = "/opt/ovis-shell/current"): string {
  if (!/^[a-z0-9.-]+$/.test(site) || !/^\/[\w./-]+$/.test(root)) throw new Error("not a site address or a folder");
  const scope = "^/s/[0-9a-f]{32}";
  return [
    `${site} {`,
    `\troot * ${root}`,
    `\t@bare path_regexp bare ^/s/([0-9a-f]{32})$`,
    `\tredir @bare /s/{re.bare.1}/ 301`,
    `\t@render path_regexp render ${scope}/~render$`,
    `\t@notrender not path_regexp ${scope}/~render$`,
    `\t@manifest path_regexp manifest ${scope}/manifest\\.webmanifest$`,
    `\t@worker path_regexp worker ${scope}/sw\\.js$`,
    `\t@revalidate path / /index.html /sw.js /manifest.webmanifest /s/*`,
    `\t@hidden path /_headers /_redirects /${SHELL_POLICY_FILES.page} /${SHELL_POLICY_FILES.render}`,
    `\t@asset {\n\t\tpath /assets/*\n\t\tfile\n\t}`,
    `\t@missingasset {\n\t\tpath /assets/*\n\t\tnot file\n\t}`,
    // what the headers below read: a file missing, unreadable or empty is no value (null) or an empty one
    `\t@nopolicy expression \`[${Object.values(SHELL_POLICY_FILES).map((name) => `"file.${root}/${name}"`).join(", ")}].exists(p, ph(req, p) in [null, ""])\``,
    // read on every answer from the copy served (relay/shell-mirror.ts writes them), never written in here: the site is
    // written once, and a policy it held stayed when a later release changed it (no WebAssembly, so no terminal, #5174)
    `\theader @notrender Content-Security-Policy "{file.${root}/${SHELL_POLICY_FILES.page}}"`,
    `\theader @render Content-Security-Policy "{file.${root}/${SHELL_POLICY_FILES.render}}"`,
    // only a file there is pinned for a year: a missing one is file_server's 404, asked for again (MISSING_ASSET_PAGE)
    `\theader @asset Cache-Control "${IMMUTABLE_CACHE}"`,
    `\theader @missingasset Cache-Control "no-store"`,
    `\theader @revalidate Cache-Control "${REVALIDATE}"`,
    `\theader ${KEPT_PATH} Set-Cookie "${KEPT_SET_COOKIE}"`,
    `\theader ${KEPT_PATH} Cache-Control "no-store"`,
    // as Pages answers it: the first script on app.ovis.sh compares this copy's build with its own
    `\theader /build.json Access-Control-Allow-Origin "*"`,
    `\trespond @hidden 404`,
    // a policy that cannot be read is an empty header, so a copy without them is not served at all
    `\trespond @nopolicy 503`,
    `\thandle @render {\n\t\trewrite * /render.html\n\t}`,
    `\thandle @manifest {\n\t\trewrite * /manifest.webmanifest\n\t}`,
    `\thandle @worker {\n\t\trewrite * /sw.js\n\t}`,
    `\thandle_path /s/* {\n\t\trewrite * /index.html\n\t}`,
    // relay/shell-mirror.ts drops the precompressed copies, which Pages never serves as files
    `\tencode zstd gzip`,
    `\tfile_server`,
    "}",
    "",
  ].join("\n");
}

export function shellFiles(manifest: string): Record<string, string> {
  return {
    "render.html": RENDER_HOST_HTML,
    "manifest.webmanifest": shellManifest(manifest),
    [MISSING_ASSET_PAGE]: "<!doctype html><title>Not found</title><p>Not found</p>\n",
    [KEPT_PATH.slice(1)]: "1\n",
    _redirects: shellRedirects(),
    _headers: shellHeaders(),
    ...appLinkFiles(),
  };
}

export function shellBuild(): Plugin {
  let manifest = "";
  return {
    name: "shell-build",
    apply: "build",
    config: () => ({ build: { rollupOptions: { output: SHELL_FILE_NAMES } }, worker: { rollupOptions: { output: SHELL_FILE_NAMES } } }),
    configResolved(config) {
      const path = join(config.root, "public", "manifest.webmanifest");
      if (!existsSync(path)) throw new Error("public/manifest.webmanifest is missing: the shell derives its manifest from it");
      manifest = readFileSync(path, "utf8");
    },
    transformIndexHtml: {
      order: "post",
      handler: (html) => shellIndexHtml(html, process.env),
    },
    // after Vite copied public/ (the app's manifest among it), which these replace or join
    writeBundle(options) {
      if (!options.dir) throw new Error("the shell build has no output directory");
      mkdirSync(options.dir, { recursive: true });
      for (const [name, content] of Object.entries(shellFiles(manifest))) {
        mkdirSync(dirname(join(options.dir, name)), { recursive: true });
        writeFileSync(join(options.dir, name), content);
      }
    },
  };
}
