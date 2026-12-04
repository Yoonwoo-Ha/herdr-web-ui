import { expect, test } from "bun:test";
import { fc } from "../../../shared/property.test-helpers.ts";
import { checkFeeds, updatePlan } from "./updates.ts";

test("built-in beta plans retain a stable fallback while an explicit feed stays exclusive (#4881)", () => {
  fc.assert(fc.property(fc.constantFrom("darwin", "linux"), fc.integer({ min: 1, max: 9999 }), (platform, id) => {
    const options = { packaged: true, platform, builtWithFeed: true, channel: "beta", linuxPackage: "deb" } as const;
    const builtIn = updatePlan({ ...options, env: {} });
    const url = `https://updates.example.invalid/build-${id}/`;
    const custom = updatePlan({ ...options, env: { OVIS_UPDATE_URL: url } });
    if (!builtIn.enabled || !custom.enabled) throw new Error("packaged beta cannot check its feeds");
    expect(checkFeeds(builtIn).map(({ channel, prerelease }) => [channel, prerelease])).toEqual([["beta", true], ["latest", false]]);
    expect(checkFeeds(custom)).toEqual([{ feed: url, channel: "beta", prerelease: true }]);
  }));
});
