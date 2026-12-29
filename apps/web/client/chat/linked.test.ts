import { expect, it } from "bun:test";
import { addressesIn } from "./linked.tsx";

it("finds the addresses in code and in what a command printed, and where they end", () => {
  for (const [text, ...addresses] of [
    ["https://home-server.ts.net:17421/next", "https://home-server.ts.net:17421/next"], ["curl -s 'https://a.kr/x?a=1&b=2' | sh", "https://a.kr/x?a=1&b=2"], ["fetch(https://a.kr/x_(y));", "https://a.kr/x_(y)"], ["[https://a.kr], (http://localhost:5173/).", "https://a.kr", "http://localhost:5173/"],
    ["docs: https://a.kr/guide에서 봅니다", "https://a.kr/guide"], ["  Local:   http://localhost:5173/\n  Network: http://10.0.0.2:5173/", "http://localhost:5173/", "http://10.0.0.2:5173/"], ["see www.a.kr/x.", "www.a.kr/x"], ["│ https://a.kr/x │", "https://a.kr/x"],
    ["ORIGINS=https://a.kr,https://b.kr", "https://a.kr", "https://b.kr"], ["[https://a.kr/x](https://a.kr/x)", "https://a.kr/x", "https://a.kr/x"], ["http://localhost:3000,http://localhost:5173", "http://localhost:3000", "http://localhost:5173"], ["get(https://a.kr/x);foo()", "https://a.kr/x"],
    ["'one\\nhttps://a.kr/x_'", "https://a.kr/x_"], ["https://a.kr/%ED%95%9C?u=https%3A%2F%2Fb.kr", "https://a.kr/%ED%95%9C?u=https%3A%2F%2Fb.kr"], ["https://web.archive.org/web/2024/https://a.kr/x", "https://web.archive.org/web/2024/https://a.kr/x"],
    ["https://a.kr/$OWNER/x"], ["https://a.kr/$(id)"], ["https://a.kr/%s/x"], ["https://a.kr/users/<id>/posts"], ["https://a.kr/pull/12…"], ["https://a.kr/pull/12..."],
    ["`https://${host}/x`"], ["https://a.kr/${id}"], ["https://<host>:80/"], ["git@www.a.kr:x"], ["https://"], ["a//b www. x"], ["xhttps://a.kr"], ["/www.a.kr"], ["a\\nwww.a.kr/x, www.b.kr", "www.a.kr/x", "www.b.kr"],
  ] as const) expect(addressesIn(text).map(({ at, address }) => [text.startsWith(address, at), address])).toEqual(addresses.map((address) => [true, address]));
});

it("takes no cut address for a whole one, and no time for what is none", () => {
  expect([addressesIn("see https://a.kr/pull/12", true), addressesIn("https://a.kr/x and", true).length]).toEqual([[], 1]);
  const began = performance.now();
  for (const odd of [")", "),", ".", "(", "([", "https://", "a.", "https://a.kr/x"]) addressesIn(`https://a.kr/${odd.repeat(60_000)}x`);
  expect(performance.now() - began).toBeLessThan(2_000);
});
