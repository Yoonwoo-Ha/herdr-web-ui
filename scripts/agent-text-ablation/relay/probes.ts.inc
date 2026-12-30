it("small files are charged their actual wire size", async () => {
  const p = pair();
  const terminal = await socket(p);
  const file = await socket(p, "/asset");
  terminal.local.onMessage = file.local.onMessage = () => undefined;
  const start = p.traces.length;
  for (let i = 0; i < 512; i++) terminal.remote.send(new Uint8Array(256));
  for (let i = 0; i < 14; i++) file.remote.send(new Uint8Array(768));
  await p.flush();
  const frames = p.traces.slice(start).filter(f => f.side === "server" && f.type === FrameType.WS_DATA);
  const bulk = frames.flatMap((f, i) => f.id === file.remote.id ? [i] : []);
  expect(bulk.length).toBe(14);
  // Measure the service between successive bulk frames. Allow one terminal frame of rounding.
  for (let i = 1; i < bulk.length; i++) {
    const last = bulk[i - 1]!;
    const target = 4 * (frames[last]!.bytes + 36);
    const between = frames.slice(last + 1, bulk[i]);
    const wire = between.reduce((sum, f) => sum + f.bytes + 36, 0);
    expect(Math.abs(wire - target)).toBeLessThan(frames[0]!.bytes + 36);
  }
});

it("keeps control traffic moving during reservation", async () => {
  const p = pair();
  const first = await socket(p), second = await socket(p);
  p.client.openHttp({ method: "GET", target: "/asset", headers: [], body: "none" });
  await p.flush();
  const file = required(p.http[0]);
  file.headers(200);
  await p.flush();
  p.hold.server = true;
  for (let i = 0; i < 64; i++) {
    first.remote.send(new Uint8Array(4096));
    second.remote.send(new Uint8Array(4096));
  }
  await p.flush();
  const writing = outcome(file.write(new Uint8Array(WS_CONTINUATION_CAPACITY)));
  await p.flush();
  p.server.receive(receipt(p.server.stats.acknowledged + 1n));
  for (let i = 0; i < 12; i++) p.server.ping();
  await p.flush();
  expect(p.held.filter(({ bytes }) => decodeFrame(bytes).type === FrameType.PING)).toHaveLength(12);
  expect(p.held.some(({ bytes }) => decodeFrame(bytes).type === FrameType.HTTP_DATA)).toBe(false);
  p.server.carrierLost();
  await writing;
});

it("protects the terminal reserve when the bulk window is full", async () => {
  const p = pair();
  const terminal = await socket(p);
  for (const target of ["/one", "/two"]) p.client.openHttp({ method: "GET", target, headers: [], body: "none" });
  await p.flush();
  for (const f of p.http) f.headers(200);
  await p.flush();
  p.hold.server = true;
  // Let a file earn a turn now, then saturate the bulk budget independently of the shared budget.
  for (let i = 0; i < 18; i++) terminal.remote.send(new Uint8Array(4096));
  await p.flush();
  p.server.receive(receipt(p.server.stats.submitted));
  await p.flush();
  const writing = p.http.map(f => outcome(f.write(new Uint8Array(512 * KiB))));
  await p.flush();
  expect(p.server.stats.bulkFlightBytes).toBeGreaterThan(MUX_FLIGHT.bulk - 17 * KiB);
  expect(p.server.stats.bulkFlightBytes).toBeLessThanOrEqual(MUX_FLIGHT.bulk);
  const start = p.held.length;
  for (let i = 0; i < 24; i++) terminal.remote.send(new Uint8Array(4096));
  await p.flush();
  expect(p.held.slice(start).filter(({ bytes }) => decodeFrame(bytes).type === FrameType.WS_DATA).length).toBeGreaterThanOrEqual(5);
  expect(p.server.stats.ordinaryFlightBytes).toBeLessThanOrEqual(MUX_FLIGHT.ordinary);
  p.server.carrierLost();
  await Promise.all(writing);
});
