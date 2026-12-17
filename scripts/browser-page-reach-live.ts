// What an agent's browser can reach (apps/host/services/browser/headless-page.ts), in a real Chrome: this PC's own
// addresses load, every way a page sends a request elsewhere ends at the proxy it was given, and WebRTC sends no UDP
// off this PC. (A name a page asks for is still looked up on this PC's resolver: headless-page.ts says why.)
//
//   bun scripts/check.ts run bun scripts/browser-page-reach-live.ts
//
// Prints one line per check; exits 1 when one fails.
import assert from "node:assert/strict";
import { createServer, type AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { openHeadlessPage } from "../apps/host/services/browser/headless-page.ts";
import { chromePath } from "./chrome-path.ts";

process.env["OVIS_CHROME_PATH"] ||= chromePath();
// the test boxes are containers, where Chrome's sandbox cannot start
process.env["OVIS_BROWSER_NO_SANDBOX"] ||= "1";

const lanAddress = Object.values(networkInterfaces()).flat().find((one) => one !== undefined && one.family === "IPv4" && !one.internal)?.address;
assert.ok(lanAddress, "the machine has a LAN address");

/** every request that reached the LAN address, and who waits for one under /f/<form> */
const lanHits: string[] = [];
const lanHeard = new Map<string, () => void>();
const FORM_PAGE = (form: string, to: string): string => {
  const act: Record<string, string> = {
    "blank-link": `<a id="act" href="${to}" target="_blank">x</a>`,
    "noopener-link": `<a id="act" href="${to}" target="_blank" rel="noopener noreferrer">x</a>`,
    "window-open": `<button id="act" onclick="window.open('${to}')">x</button>`,
    "named-window": `<button id="act" onclick="window.open('${to}', 'agentwin', 'width=300')">x</button>`,
    "opener-assign": `<button id="act" onclick="const w = window.open(''); w.location.assign('${to}')">x</button>`,
    "meta-refresh": `<button id="act" onclick="const w = window.open(''); w.document.write('<meta http-equiv=refresh content=&quot;0;url=${to}&quot;>'); w.document.close()">x</button>`,
    "image": `<button id="act" onclick="const i = new Image(); i.src = '${to}'; document.body.append(i)">x</button>`,
    "form-blank": `<form method="post" action="${to}" target="_blank"><button id="act">x</button></form>`,
    "iframe-target": `<iframe name="f" src="about:blank" width="10" height="10"></iframe><a id="act" href="${to}" target="f">x</a>`,
  };
  return act[form]!;
};
const FORMS = ["blank-link", "noopener-link", "window-open", "named-window", "opener-assign", "meta-refresh", "image", "form-blank", "iframe-target"];
const site = Bun.serve({
  // IPv4 and IPv6 alike, so [::1] is served too
  hostname: "::", port: 0,
  fetch(request): Response {
    const url = new URL(request.url);
    const html = (body: string): Response => new Response(`<!doctype html><title>here</title>${body}`, { headers: { "content-type": "text/html" } });
    if (url.hostname === lanAddress) {
      lanHits.push(url.pathname);
      for (const [form, heard] of lanHeard) if (url.pathname === `/f/${form}`) heard();
      return html("LAN_ONLY_PAGE");
    }
    const form = /^\/forms\/([a-z-]+)$/.exec(url.pathname)?.[1];
    return html(form === undefined ? "" : FORM_PAGE(form, `http://${lanAddress}:${site.port}/f/${form}`));
  },
});

/**
 * A proxy that takes a connection, notes the address it was asked for and closes it, as the browser's own refusing
 * proxy does: each request that would leave the PC shows here, a signal of its own that the attempt was made.
 */
const proxyHeard = new Map<string, () => void>();
const recorder = createServer((socket) => {
  socket.once("data", (chunk) => {
    const target = /^[A-Z]+ (\S+)/.exec(chunk.toString("latin1"))?.[1] ?? "";
    for (const [mark, heard] of proxyHeard) if (target.includes(mark)) heard();
    socket.destroy();
  });
  socket.on("error", () => undefined);
});
await new Promise<void>((resolve) => recorder.listen(0, "127.0.0.1", resolve));
const proxy = `http://127.0.0.1:${(recorder.address() as AddressInfo).port}`;
// a launcher before the test seam read its proxy from here: set so that this check can show such a launcher failing
process.env["OVIS_BROWSER_PROXY"] = proxy;

/** the first of: the proxy saw a request naming `mark`, the LAN address saw /f/<mark>, or nothing in 10 s */
async function reached(mark: string, act: () => Promise<unknown>): Promise<string> {
  const first = Promise.withResolvers<string>();
  proxyHeard.set(mark, () => first.resolve("proxy"));
  lanHeard.set(mark, () => first.resolve("lan"));
  try {
    await act();
    return await Promise.race([first.promise, Bun.sleep(10_000).then(() => "nowhere in 10 s")]);
  } finally {
    proxyHeard.delete(mark);
    lanHeard.delete(mark);
  }
}

const packets: string[] = [];
const udp = await Bun.udpSocket({ hostname: lanAddress, port: 0, socket: { data(_socket, data) { packets.push(Buffer.from(data).toString("latin1")); } } });
const page = await openHeadlessPage({ onFrame: () => undefined, onExit: () => undefined }, { proxy });
const here = `http://127.0.0.1:${site.port}`;
const click = async (selector: string): Promise<void> => {
  const at = await page.evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`) as { x: number; y: number };
  await page.click(at.x, at.y);
};

let failed = 0;
async function check(name: string, run: () => Promise<string | void>): Promise<void> {
  try {
    const detail = await run();
    console.log(`[reach] ok: ${name}${detail ? ` (${detail})` : ""}`);
  } catch (error) {
    failed += 1;
    console.log(`[reach] FAIL: ${name} (${error instanceof Error ? error.message.split("\n")[0] : String(error)})`);
  }
}

await check("this PC's own addresses still load: 127.0.0.2, [::1], localhost, foo.localhost", async () => {
  for (const host of ["127.0.0.2", "[::1]", "localhost", "foo.localhost"]) {
    await page.navigate(`http://${host}:${site.port}/`);
    assert.equal(page.title(), "here", host);
  }
});

for (const form of FORMS) {
  await check(`a request the page sends elsewhere by ${form} ends at the proxy`, async () => {
    await page.navigate(`${here}/forms/${form}`);
    const where = await reached(form, () => click("#act"));
    assert.deepEqual(lanHits.filter((hit) => hit === `/f/${form}`), [], "requests that reached the LAN address");
    assert.equal(where, "proxy", "where the request went");
  });
}

await check("WebRTC sends no UDP off this PC (STUN and TURN servers at the LAN address)", async () => {
  await page.navigate(here);
  // the page's own signal: ICE gathering is over, every STUN or TURN request it would make has been made
  const candidates = await page.evaluate(`(async () => {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'turn:${lanAddress}:${udp.port}?transport=udp', username: 'MARK', credential: 'x' }, { urls: 'stun:${lanAddress}:${udp.port}' }] });
    const found = []; pc.onicecandidate = (e) => { if (e.candidate) found.push(e.candidate.type + '/' + e.candidate.protocol); };
    const gathered = new Promise((done) => { pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') done(); }; });
    pc.createDataChannel('x');
    await pc.setLocalDescription(await pc.createOffer());
    await Promise.race([gathered, new Promise((done) => setTimeout(done, 10000))]);
    pc.close();
    return found;
  })()`) as string[];
  assert.equal(packets.length, 0, `UDP packets at the LAN address (candidates ${JSON.stringify(candidates)})`);
  return `candidates ${JSON.stringify(candidates)}, 0 packets`;
});

page.close();
await site.stop(true);
udp.close();
recorder.close();
process.exit(failed === 0 ? 0 : 1);
