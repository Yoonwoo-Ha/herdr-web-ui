import { expect, it } from "bun:test";
import { sites } from "./sites.ts";

it("goes by what an address says: wherever a Chrome gets to, and never to Ovis", () => {
  const { named } = sites();
  for (const url of ["https://mail.example.com/inbox?a=1#b", "http://shop.example.com:8443/", "https://93.184.216.34/", "https://[2606:4700::1111]/", "https://example.com./", "https://xn--ob0b60z.kr/", "https://notovis.sh/", "about:blank", "about:srcdoc", "data:text/html,a", "chrome-error://chromewebdata/", "blob:https://example.com/1f", "blob:null/1f",
    // what stands in their own networks, and on that computer
    "http://router/", "http://localhost:3000/", "http://127.0.0.1:5173/", "http://192.168.1.1/", "http://10.1.2.3/", "https://wiki.corp.internal/", "http://[::1]/", "https://nas.tail1234.ts.net/",
  ]) expect([url, named(url)]).toEqual([url, true]);
  for (const url of [
    // other kinds of address, and one with a name to sign in with
    "", "file:///etc/passwd", "chrome://settings", "chrome-extension://abc/x.html", "view-source:https://example.com/", "javascript:alert(1)", "ftp://example.com/", "ws://example.com/", "https://me:key@example.com/", "https://me@example.com/",
    "https://ovis.sh/", "https://app.ovis.sh/pc/1", "https://APP.OVIS.SH./", "blob:https://app.ovis.sh/1f",
  ]) expect([url, named(url)]).toEqual([url, false]);
  // what another extension shows in a page stands in a frame of it
  expect(named("chrome-extension://abc/x.html", true)).toBe(true);
});

it("has all looked at that may be the Ovis of a PC of theirs: whatever stands in a network of theirs, however its address is written", () => {
  const { near } = sites({ homes: ["Agents.example.org"] });
  for (const url of [
    "http://router/", "http://localhost:7317/", "http://a.localhost/", "http://mac-mini.local:7317/", "https://pc.tail1234.ts.net:17421/", "http://nas.lan/", "http://pc.home.arpa/", "https://ovis.corp.internal/",
    "http://127.0.0.1:7317/", "http://2130706433/", "http://0x7f.1/", "http://0/", "http://10.1.2.3/", "http://172.16.0.1/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data", "http://100.106.1.2:17690/",
    // each device at home has one of these, as sites have
    "http://[::1]/", "http://[fe80::1]/", "http://[fd7a:115c:a1e0::1]/", "http://[::ffff:127.0.0.1]/", "https://[2001:4860:1:2::1]/",
    // the PC itself, by its own name
    "https://agents.example.org/", "https://a.agents.example.org:17421/",
  ]) expect([url, near(url)]).toEqual([url, true]);
  for (const url of ["https://example.com/", "http://example.com:8080/", "https://93.184.216.34/", "https://localhost.example.com/", "about:blank", "data:text/html,a", "blob:http://192.168.0.1/1f", "chrome-error://chromewebdata/", ""]) expect([url, near(url)]).toEqual([url, false]);
  expect(sites().near("https://agents.example.org/")).toBe(false);
});
