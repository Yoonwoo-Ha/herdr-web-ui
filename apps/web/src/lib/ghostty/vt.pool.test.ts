import { expect, spyOn, test } from "bun:test";

test("nine terminals share the preloaded engine file, sit on two instances, and give their seats back", async () => {
  // a loader of its own, so no other test's engine is cached in it
  const loader = (await import(`./vt.ts?fresh=${Math.random()}`)) as typeof import("./vt.ts");
  const fetches = spyOn(globalThis, "fetch");
  const engineRequests = () => fetches.mock.calls.filter(([input]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return url.endsWith("ghostty-vt.wasm");
  });
  try {
    const preload = loader.preloadGhostty();
    expect(engineRequests()).toHaveLength(1);
    expect(loader.enginePoolStats()).toHaveLength(0);
    const vts = await Promise.all(Array.from({ length: 9 }, () => loader.GhosttyVt.create(20, 4, {})));
    await preload;
    expect(engineRequests()).toHaveLength(1);
    const shared = loader.enginePoolStats().filter((each) => !each.alone);
    expect(shared.map((each) => each.terminals)).toEqual([8, 1]);
    for (const vt of vts) vt.dispose();
    expect(loader.enginePoolStats().filter((each) => !each.alone).map((each) => each.terminals)).toEqual([0]);
  } finally {
    fetches.mockRestore();
  }
});

test("a failed preload leaves the first terminal free to fetch the engine again", async () => {
  const loader = (await import(`./vt.ts?fresh=${Math.random()}`)) as typeof import("./vt.ts");
  const unavailable = spyOn(globalThis, "fetch").mockImplementation(Object.assign(
    async () => new Response(null, { status: 503 }), { preconnect: globalThis.fetch.preconnect },
  ));
  try {
    await expect(loader.preloadGhostty()).rejects.toThrow();
  } finally {
    unavailable.mockRestore();
  }
  const vt = await loader.GhosttyVt.create(20, 4);
  vt.dispose();
});
