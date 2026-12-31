import { setRequestRoute } from "../platform/http.ts";
import { handleTelemetryRequest } from "../services/telemetry.ts";
import { handlePreferencesRequest } from "../services/preferences.ts";
import { handleSeenRequest } from "../services/notify/seen.ts";
import { handleSystemRequest } from "../services/system-stats.ts";
import { USER_FONTS_PATH } from "../../../packages/protocol/user-fonts.ts";
import { handleUserFontsRequest } from "../services/user-fonts.ts";
import { handleSharedUsageRequest, handleStatuslineRequest, handleUsageRequest, legacyGrokPlaceKey } from "../services/usage/usage.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";

/** What this PC keeps for its browsers: connection reports, telemetry, preferences, finishes seen, its load and fonts. */
export function serviceRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, url, pathname, ctx, client } = route;
  const { options, preferences, seen, clientConnectionLog } = ctx.services;
  if (pathname === "/api/connection-diagnostics") { setRequestRoute(pathname); return clientConnectionLog.handle(request, client ?? "unknown"); }
  if (pathname === "/api/telemetry") { setRequestRoute(pathname); return handleTelemetryRequest(request, options.telemetry); }
  // what every browser of this server shares; a watching device reads it and cannot change it (above)
  if (pathname === "/api/preferences") { setRequestRoute(pathname); return handlePreferencesRequest(request, preferences); }
  // the finishes read in some browser of this server; a watching device reads them and cannot add to them (above)
  if (pathname === "/api/seen") { setRequestRoute(pathname); return handleSeenRequest(request, seen); }

  if (pathname === "/api/system") { setRequestRoute(pathname); return handleSystemRequest(request, ctx.services.systemSampler); }
  if (pathname === USER_FONTS_PATH || pathname.startsWith(`${USER_FONTS_PATH}/`)) return handleUserFontsRequest(request, pathname, ctx.services.fontsDir, url.search);
  return NO_ROUTE;
}

/** Plan usage: this PC's readings, its accounts, the status line and the sign-in a reading needs. */
export function usageRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, url, pathname, ctx, readOnly, loginOwner } = route;
  const { preferences, usageLogin, usage } = ctx.services;
  const { collector } = ctx.services.core;
  if (pathname === "/api/usage") {
    setRequestRoute(pathname);
    return handleUsageRequest(request, url, ctx.services.usageAccounts, {
      onReport: (report) => {
        const currentHidden = preferences.get().settings.usageHidden;
        if (!Array.isArray(currentHidden) || currentHidden.length === 0) return;
        const grokPlaces = new Set(report.providers.filter((provider) => provider.id === "grok" && provider.key.startsWith("grok@")).map((provider) => provider.key));
        const aliases = ctx.services.usageAccounts.legacyAliases();
        const legacyToPlaces = new Map<string, string[]>();
        for (const provider of report.providers) {
          const alias = aliases.get(provider.key);
          if (alias === undefined || legacyGrokPlaceKey(alias) === provider.key) continue;
          const list = legacyToPlaces.get(alias);
          if (list) list.push(provider.key);
          else legacyToPlaces.set(alias, [provider.key]);
        }
        if (grokPlaces.size === 0 && legacyToPlaces.size === 0) return;
        const shownExceptions = new Set(ctx.services.usageAccounts.legacyShown());
        let migrated = false;
        const nextHidden: string[] = [];
        const seenHidden = new Set<string>();
        const pushHidden = (key: string) => {
          if (!seenHidden.has(key)) { seenHidden.add(key); nextHidden.push(key); }
        };
        for (const key of currentHidden) {
          if (typeof key !== "string") continue;
          const grokPlace = legacyGrokPlaceKey(key);
          if (grokPlace !== null && grokPlaces.has(grokPlace)) {
            migrated = true;
            pushHidden(grokPlace);
            continue;
          }
          // Preserve one-to-many legacy workspace/org keys so sibling and future homes stay covered,
          // and expand every currently discovered place unless explicitly un-hidden.
          pushHidden(key);
          for (const placeKey of legacyToPlaces.get(key) ?? []) {
            if (!shownExceptions.has(placeKey) && !seenHidden.has(placeKey)) {
              migrated = true;
              pushHidden(placeKey);
            }
          }
        }
        if (migrated) {
          try { preferences.set({ settings: { usageHidden: nextHidden } }); } catch {}
        }
      },
    });
  }
  if (pathname === "/api/usage/shared") {
    setRequestRoute(pathname);
    return handleSharedUsageRequest(request, url, ctx.services.usageAccounts, {
      isEnabled: () => preferences.get().settings.showUsage === true,
      excludedKeys: () => ctx.services.usageAccounts.peerExcludedKeys(preferences.get().settings.usageHidden),
      order: () => {
        const saved = preferences.get().settings.usageOrder;
        return Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : [];
      },
    });
  }
  if (pathname === "/api/usage/accounts") { setRequestRoute(pathname); return ctx.services.usageAccounts.handle(request); }
  // on or off only: the server decides what is installed and where (apps/host/agents/claude/statusline-install.ts)
  if (pathname === "/api/usage/statusline") { setRequestRoute(pathname); return handleStatuslineRequest(request, usage); }
  if (pathname === "/api/usage/login") { setRequestRoute(pathname); ctx.timeout(request, 30); return usageLogin.handle(request, collector.trackPane, loginOwner, readOnly); }
  // the browser's sign-in dialog: a followed login's prompt, the code its page showed, and stopping it (a watching device: none)
  if (pathname === "/api/usage/login/prompt" || pathname === "/api/usage/login/code" || pathname === "/api/usage/login/cancel") { setRequestRoute(pathname); return usageLogin.handlePrompt(request, readOnly, loginOwner); }
  return NO_ROUTE;
}