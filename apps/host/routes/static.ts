/**
 * Cache-Control is decided per file on purpose: Vite fingerprints everything under
 * /assets/ and /next/assets/, so those are safe to pin for a year, while the service worker, the web
 * manifest and the index.html shell must revalidate on every load - a cached sw.js
 * or shell pins the installed PWA to a build the user can no longer get rid of.
 */

import type { BunFile } from "bun";
import { existsSync } from "node:fs";
import { join, normalize, resolve, sep } from "node:path";
import { accountServiceOrigin, CSP_DIRECTIVES, DEFAULT_ACCOUNT_SERVICE, IMMUTABLE_CACHE, parseFrameAncestors, REVALIDATE, shellContentSecurityPolicy } from "../../../packages/protocol/web-policy.ts";
import { GLOBAL_RELAY, REGIONAL_RELAYS } from "../../../packages/protocol/relay-regions.ts";
import { FIRST, NEW_FIRST, TODAY } from "../../../next/protocol/first.ts";
import { ASSETS } from "../platform/entries.ts";

export { accountServiceOrigin, DEFAULT_ACCOUNT_SERVICE, IMMUTABLE_CACHE, parseFrameAncestors, REVALIDATE, shellContentSecurityPolicy };

// A URL's pathname is not a file path: on Windows it is `/C:/...`, and spaces come percent-encoded.
const DIST_DIR = join(ASSETS, "dist");

/** Bun's built-in MIME table serves .md as text/markdown and omits charset on .webmanifest. */
const MIME_OVERRIDES: Record<string, string> = {
  ".md": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

/** Files whose URL never changes but whose contents decide what the app becomes. */
const REVALIDATED_PATHS = new Set(["/sw.js", "/manifest.webmanifest", "/index.html", "/next/index.html"]);

const SHORT_CACHE = "public, max-age=86400";

function contentTypeFor(path: string, file: BunFile): string {
  const dot = path.lastIndexOf(".");
  if (dot !== -1) {
    const override = MIME_OVERRIDES[path.slice(dot)];
    if (override !== undefined) return override;
  }
  return (file.type || "application/octet-stream").replace(";charset=", "; charset=");
}

function cacheControlFor(pathname: string): string {
  if (REVALIDATED_PATHS.has(pathname)) return REVALIDATE;
  if (pathname.startsWith("/assets/") || pathname.startsWith("/next/assets/")) return IMMUTABLE_CACHE;
  return SHORT_CACHE;
}

/**
 * The policy both headers carry, before contentSecurityPolicy() adds the request's host to `frame-src`
 * and the account service to `connect-src`. A browser script that serves a build of its own sends it as it is:
 * serveStatic reads only this checkout's dist/, and sends no policy before that is built.
 */
export const CONTENT_SECURITY_POLICY = CSP_DIRECTIVES.join("; ");

/** A host name or bracketed IPv6 address, nothing that could end or add a directive. */
const FRAMEABLE_HOST = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])$/i;

/** A directory entry never extends the page policy. Only configured and built-in relay origins do. */
function browserRelays(): string {
  const relays = new Set([GLOBAL_RELAY, ...REGIONAL_RELAYS]);
  const configured = process.env["OVIS_RELAY_URL"];
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === "wss:" && !url.username && !url.password && FRAMEABLE_HOST.test(url.hostname)) relays.add(url.origin);
    } catch { /* a malformed setting adds nothing */ }
  }
  return [...relays].join(" ");
}

const cspCache = new Map<string, string>();
const warnedFrameAncestors = new Set<string>();

/** The policy for a request from `origin` (requestOrigin): its host's other ports may be framed. */
export function contentSecurityPolicy(origin?: string, options?: { allowFrameAncestors?: boolean }): string {
  const account = accountServiceOrigin(process.env["OVIS_ACCOUNT_SERVICE_URL"] ?? DEFAULT_ACCOUNT_SERVICE);
  // Browser-direct multi-PC (OtherPcs) also opens migrated/saved relay pairings when the account service is off.
  const relays = browserRelays();
  const rawAncestors = options?.allowFrameAncestors === false ? "" : (process.env["OVIS_FRAME_ANCESTORS"] ?? "");
  const key = `${origin ?? ""}\0${account ?? ""}\0${relays}\0${rawAncestors}`;
  const cached = cspCache.get(key);
  if (cached !== undefined) return cached;
  let host: string | null = null;
  try {
    host = origin === undefined ? null : new URL(origin).hostname;
  } catch {
    host = null;
  }
  const frameable = host !== null && FRAMEABLE_HOST.test(host);
  const ancestors = rawAncestors === "" ? { origins: [], invalid: false } : parseFrameAncestors(rawAncestors);
  if (ancestors.invalid && !warnedFrameAncestors.has(rawAncestors)) {
    if (warnedFrameAncestors.size >= 64) warnedFrameAncestors.clear();
    warnedFrameAncestors.add(rawAncestors);
    console.warn("Ignoring invalid OVIS_FRAME_ANCESTORS; keeping frame-ancestors 'none'. Expected whitespace-separated https:// origins with no wildcards or paths.");
  }
  const policy = CSP_DIRECTIVES.map((directive) => {
    if (directive === "frame-src 'self'") {
      const extras = [frameable ? `http://${host}:* https://${host}:*` : "", account !== null ? "blob:" : ""].filter(Boolean);
      return extras.length > 0 ? `frame-src 'self' ${extras.join(" ")}` : directive;
    }
    if (directive === "connect-src 'self'") {
      const extras = [account ?? "", relays].filter(Boolean);
      return extras.length > 0 ? `connect-src 'self' ${extras.join(" ")}` : directive;
    }
    if (directive === "media-src 'self'" && account !== null) return "media-src 'self' blob:";
    if (directive === "frame-ancestors 'none'" && ancestors.origins.length > 0) return `frame-ancestors 'self' ${ancestors.origins.join(" ")}`;
    return directive;
  }).join("; ");
  if (cspCache.size >= 64) cspCache.clear();
  cspCache.set(key, policy);
  return policy;
}

/**
 * OVIS_CSP=report-only measures the policy above without enforcing it: the browser
 *   logs what the policy would have blocked and the app keeps working. `report-only` is the
 *   measurement mode; anything else enforces.
 */
function cspHeader(origin?: string, options?: { allowFrameAncestors?: boolean }): Record<string, string> {
  const mode = process.env["OVIS_CSP"];
  const policy = contentSecurityPolicy(origin, options);
  return mode === "report-only"
    ? { "content-security-policy-report-only": policy }
    : { "content-security-policy": policy };
}

/**
 * Each PC is its own origin, so two PCs installed on one phone are two apps, and both would be called
 * "Ovis" (#476). Read on every request, like OVIS_CSP; the manifest and the shell revalidate on every
 * load, so an installed app learns a new name without a reinstall.
 */
export function appName(): string | null {
  const name = process.env["OVIS_APP_NAME"]?.trim();
  return name ? name : null;
}

/** The manifest under another name: `short_name` is the home-screen label, `name` the rest. */
export function renameManifest(manifest: string, name: string): string {
  return JSON.stringify({ ...JSON.parse(manifest), name, short_name: name }, null, 2);
}

/**
 * The manifest with the app's own absolute id as a related application. Chromium's
 * getInstalledRelatedApps() matches `platform: "webapp"` entries by absolute id only, so a tab
 * in the browser can find the installed copy of the same origin. The origin differs per PC and
 * per proxy, so it is added per request, never written into apps/web/public/manifest.webmanifest.
 */
export function manifestBody(text: string, origin: string): string {
  const name = appName();
  const parsed = JSON.parse(text) as Record<string, unknown>;
  return JSON.stringify({
    ...parsed,
    ...(name ? { name, short_name: name } : {}),
    related_applications: [{ platform: "webapp", id: `${origin}/` }],
  }, null, 2);
}

/**
 * The origin a browser used to reach this request: the scheme from X-Forwarded-Proto when a
 * proxy states one (http or https), else the request URL's, and the host from the Host header.
 */
export function requestOrigin(request: Request): string {
  const url = new URL(request.url);
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const scheme = forwarded === "http" || forwarded === "https" ? forwarded : url.protocol.slice(0, -1);
  return `${scheme}://${request.headers.get("host") ?? url.host}`;
}

const APPLE_TITLE = /(<meta name="apple-mobile-web-app-title" content=")[^"]*(")/;

/** The shell under another name: an iOS home-screen install takes its label from this meta. */
export function renameShell(html: string, name: string): string {
  const content = Bun.escapeHTML(name);
  return html.replace(APPLE_TITLE, (_, start: string, end: string) => `${start}${content}${end}`);
}

/**
 * The shell with the account service its own pages sign in to (`ovis-pc-account-service`, read by
 * packages/account/service.ts): the very origin `connect-src` admits, so the two never disagree, and
 * none when the account is off. The hosted shell's `ovis-account-service` is another meta.
 */
export function accountShell(html: string): string {
  const origin = accountServiceOrigin(process.env["OVIS_ACCOUNT_SERVICE_URL"] ?? DEFAULT_ACCOUNT_SERVICE);
  return origin === null ? html : html.replace("</head>", `<meta name="ovis-pc-account-service" content="${origin}" />\n</head>`);
}

/** Whether `/` opens the new screens (next/protocol/first.ts), as this server is told or this build has it. */
export function newFirst(): boolean {
  const told = process.env["OVIS_NEW_FIRST"];
  if (told === "1" || told === "0") return told === "1";
  return NEW_FIRST;
}

/** Either page, with the word that this PC opens the new screens first. It stands before the first script, which asks for it. */
export const firstPage = (html: string): string => newFirst() ? html.replace("</title>", `</title>\n    <meta name="${FIRST}" content="1" />`) : html;

async function body(file: BunFile, kind: "manifest" | "shell" | null, nextPage: string, origin?: string): Promise<BunFile | string> {
  if (kind === "manifest" && origin !== undefined) return manifestBody(await file.text(), origin);
  const name = appName();
  if (kind === "shell") {
    const page = accountShell(name ? renameShell(await file.text(), name) : await file.text());
    return existsSync(nextPage) ? firstPage(page) : page;
  }
  if (!name || !kind) return file;
  return renameManifest(await file.text(), name);
}

function encodings(header: string | null | undefined): Array<"br" | "gzip" | "identity"> {
  if (!header?.trim()) return ["identity"];
  const weights = new Map<string, number>();
  for (const item of header.split(",")) {
    const match = /^\s*([\w*-]+)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(item);
    // x-gzip is gzip's older name (RFC 9110 §8.4.1.3): one weight for both
    if (match) weights.set(match[1]!.toLowerCase().replace(/^x-gzip$/, "gzip"), match[2] === undefined ? 1 : Number(match[2]));
  }
  const weight = (coding: string): number => weights.get(coding) ?? (coding === "identity" ? (weights.get("*") === 0 ? 0 : 0.001) : weights.get("*") ?? 0);
  return (["br", "gzip", "identity"] as const).filter(coding => weight(coding) > 0).sort((a, b) => weight(b) - weight(a));
}

async function isRegularFile(file: BunFile): Promise<boolean> {
  try {
    return (await file.stat()).isFile();
  } catch {
    return false;
  }
}

/**
 * The worker of 0.5.19, which answers the first start after an update, keeps the page it gets in the place of its own, once it
 * has every file that names itself this way, and somebody who goes back to 0.5.19 would find these screens there while the
 * PC is off, without their files. It cannot have this one, and so keeps its own. To a browser it is a comment.
 */
const NOT_KEPT = '<!-- <link href="/assets/not-kept.css"> -->';

/** The web client built into `dist`: this checkout's dist/ unless a server names another (ServerOptions.distDir). */
export function staticSite(named = DIST_DIR): (pathname: string, acceptEncoding?: string | null, origin?: string, search?: string) => Promise<Response> {
  // absolute once, from where the server started: join() drops a leading "./", and a sibling such as dist-old is not inside
  const dist = resolve(named);
  // the new client (next/client) is built into dist/next, and its page stands for all its screens
  const nextPath = join(dist, "next", "index.html");
  return async (pathname, acceptEncoding, origin, search = "") => {
    const indexPath = join(dist, "index.html");
    if (!existsSync(indexPath)) {
      return new Response(
        "Ovis server is running, but the browser client has not been built yet.\nRun: bun run build\n",
        { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } },
      );
    }
    const relative = normalize(pathname).replace(/^(\.\.[/\\])+/, "");
    const candidate = join(dist, relative);
    if (candidate.startsWith(dist + sep) && relative !== "/") {
      const file = Bun.file(candidate);
      const isImmutableAsset = pathname.startsWith("/assets/") && /\.(?:js|css|wasm)$/.test(pathname);
      if (isImmutableAsset) {
        const brCandidate = Bun.file(`${candidate}.br`);
        const gzCandidate = Bun.file(`${candidate}.gz`);
        const [hasIdentity, hasBr, hasGz] = await Promise.all([isRegularFile(file), isRegularFile(brCandidate), isRegularFile(gzCandidate)]);
        if (hasIdentity) {
          // Only immutable JS/CSS/WebAssembly get build-time sidecars (scripts/compressed-assets.ts).
          // Never compress user/API data, the service worker, or the shell on a request's hot path.
          const contentType = contentTypeFor(candidate, file);
          for (const encoding of encodings(acceptEncoding)) {
            const bodyFile = encoding === "identity" ? file : encoding === "br" ? (hasBr ? brCandidate : null) : (hasGz ? gzCandidate : null);
            if (bodyFile === null) continue;
            return new Response(bodyFile, { headers: { "content-type": contentType, "cache-control": IMMUTABLE_CACHE,
              vary: "Accept-Encoding", ...cspHeader(), ...(encoding === "identity" ? {} : { "content-encoding": encoding }) } });
          }
          return new Response(null, { status: 406, headers: { vary: "Accept-Encoding", ...cspHeader() } });
        }
      } else if (candidate !== nextPath && candidate !== indexPath && await isRegularFile(file)) {
        const kind = pathname === "/manifest.webmanifest" ? "manifest" : null;
        return new Response(await body(file, kind, nextPath, origin), {
          headers: { "content-type": contentTypeFor(candidate, file), "cache-control": cacheControlFor(pathname), ...cspHeader(origin) },
        });
      }
    }
    // a missing file is not a page: the shell under a bundle's URL fails as a script anyway, and a
    // service worker would keep it there. An old tab asks for its own build's chunks after an update.
    if (pathname.startsWith("/assets/") || pathname.startsWith("/icons/") || pathname.startsWith("/next/assets/")) {
      return new Response(null, { status: 404, headers: { "cache-control": REVALIDATE, ...cspHeader() } });
    }
    // the earlier screens open for what only they have (TODAY), and take the return of a sign-in that they began
    const earlier = pathname === "/callback" || new URLSearchParams(search).has(TODAY);
    if (!earlier && (newFirst() || !/^\/(?:index\.html)?$/.test(pathname)) && existsSync(nextPath)) {
      const name = appName(), page = await Bun.file(nextPath).text();
      return new Response(firstPage(accountShell(name ? renameShell(page, name) : page)).replace("</body>", `${NOT_KEPT}</body>`), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": REVALIDATE, ...cspHeader(origin) } });
    }
    return new Response(await body(Bun.file(indexPath), "shell", nextPath), {
      // a sign-in's return carries its code in the address (apps/web/src/lib/account/ownWindow.ts): no cache keeps that page, and nothing may frame it
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": pathname === "/callback" ? "no-store" : REVALIDATE, ...cspHeader(origin, { allowFrameAncestors: pathname !== "/callback" }) },
    });
  };
}

export const serveStatic = staticSite();
