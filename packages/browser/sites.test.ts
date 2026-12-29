import { expect, it } from "bun:test";
import { type Place, sites } from "./sites.ts";

/** A computer in a network at home, whose names lead where the table says. */
const placeOf = (leads: Record<string, readonly string[]> = {}, networks = ["192.168.0.7/24", "2001:4860:1:2::7/64"]): Place => ({ resolve: async (host) => { const found = leads[host]; if (!found) throw new Error("not found"); return found; }, networks: () => networks });
const HOME = "agents.example.org";

it("goes by what an address says: to a site of the internet, and never to a network's own names, to that computer or to Ovis", () => {
  const { named } = sites(placeOf(), { homes: [HOME] });
  for (const url of ["https://mail.example.com/inbox?a=1#b", "http://shop.example.com:8443/", "https://93.184.216.34/", "https://[2606:4700::1111]/", "https://example.com./", "https://xn--ob0b60z.kr/", "https://notovis.sh/", "about:blank", "about:srcdoc", "data:text/html,a", "chrome-error://chromewebdata/", "blob:https://example.com/1f", "blob:null/1f"]) expect([url, named(url)]).toEqual([url, true]);
  for (const url of [
    // other kinds of address, and one with a name to sign in with
    "", "file:///etc/passwd", "chrome://settings", "chrome-extension://abc/x.html", "view-source:https://example.com/", "javascript:alert(1)", "ftp://example.com/", "ws://example.com/", "https://me:key@example.com/", "https://me@example.com/",
    // names of a network, and Ovis
    "http://router/", "http://localhost:3000/", "http://a.localhost/", "https://ovis.sh/", "https://app.ovis.sh/pc/1", "https://APP.OVIS.SH./", `https://${HOME}/`, `https://a.${HOME}:17421/`, "blob:https://app.ovis.sh/1f",
    // addresses, however they are written
    "http://127.0.0.1:7317/", "http://2130706433/", "http://0x7f.1/", "http://0/", "http://10.1.2.3/", "http://172.16.0.1/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data", "http://100.106.1.2:17690/", "http://198.18.0.1/", "http://224.0.0.1/", "http://255.255.255.255/",
    "http://[::1]/", "http://[::]/", "http://[fe80::1]/", "http://[fd7a:115c:a1e0::1]/", "http://[::ffff:127.0.0.1]/", "http://[::ffff:93.184.216.34]/", "http://[2002:7f00:1::]/", "http://[2001:0:1::]/", "http://[64:ff9b::7f00:1]/", "http://[64:ff9b::a01:203]/",
    // of the network that it is in, which has addresses of the internet as well
    "http://[2001:4860:1:2::1]/",
  ]) expect([url, named(url)]).toEqual([url, false]);
  expect([named("https://[64:ff9b::5db8:d822]/"), named("https://[2001:4860:1:3::1]/")]).toEqual([true, true]);
  // what another extension shows in a page stands in a frame of it
  expect(named("chrome-extension://abc/x.html", true)).toBe(true);
});

it("goes by where a name leads to on that computer: to the internet with all of its addresses, or nowhere", async () => {
  const { leads } = sites(placeOf({
    "example.com": ["93.184.216.34", "2606:4700::1111"], "intranet.example.com": ["10.0.0.5"], "both.example.com": ["93.184.216.34", "192.168.0.9"], "pc.tail1234.ts.net": ["100.106.1.2", "fd7a:115c:a1e0::1"],
    "near.example.com": ["2001:4860:1:2::9"], "none.example.com": [], "four.example.com": ["64:ff9b::5db8:d822"], "hidden.example.com": ["64:ff9b::c0a8:1"], "odd.example.com": ["not an address"],
  }));
  const found = async (host: string) => leads(`https://${host}/`);
  expect(await Promise.all(["example.com", "four.example.com"].map(found))).toEqual([true, true]);
  for (const host of ["intranet.example.com", "both.example.com", "pc.tail1234.ts.net", "near.example.com", "none.example.com", "hidden.example.com", "odd.example.com", "unknown.example.com"]) expect([host, await found(host)]).toEqual([host, false]);
  // what is no site of its own is asked nobody
  expect(await Promise.all(["about:blank", "blob:https://example.com/1f", "data:text/html,a"].map((url) => leads(url)))).toEqual([true, true, true]);
});

it("asks there for an address in numbers as for a name: somebody may have joined the network that it is of since", async () => {
  const lan = "192.168.0.7/24", asked: string[] = [];
  let networks = [lan];
  const { named, leads } = sites({ networks: () => networks, resolve: async (host) => { asked.push(host); networks = [lan, "93.184.216.34/24"]; return [host]; } }), url = "https://93.184.216.36/";
  expect([named(url), await leads(url), named(url), asked]).toEqual([true, false, false, ["93.184.216.36"]]);
});

it("goes by where a document of plain http has come from: an address of the internet, at the port that its own address names", () => {
  type From = Parameters<ReturnType<typeof sites>["came"]>;
  const { came } = sites(placeOf()), plain = "http://example.com/a", other = "http://example.com:8080/";
  for (const given of [[plain, "93.184.216.34", 80], [other, "93.184.216.34", 8080], [plain, "[2606:4700::1111]", 80], [plain, "2606:4700::1111", 80], [plain, "[64:ff9b::5db8:d822]", 80]] as From[]) expect([given, came(...given)]).toEqual([given, true]);
  for (const given of [
    // that computer, its networks and another PC of theirs, whatever the name said before
    [plain, "127.0.0.1", 80], [plain, "[::1]", 80], [plain, "192.168.0.9", 80], [plain, "10.0.0.5", 80], [plain, "[fe80::1]", 80], [plain, "[2001:4860:1:2::9]", 80], [plain, "[64:ff9b::c0a8:1]", 80], [plain, "100.106.1.2", 80], [plain, "[fd7a:115c:a1e0::1]", 80],
    // a proxy has fetched it, from wherever
    [plain, "93.184.216.34", 3128], [other, "93.184.216.34", 80],
    // nobody has said
    [plain], [plain, "", 0], [plain, "not an address", 80], [plain, "fe80::1%en0", 80], ["", "93.184.216.34", 80],
  ] as From[]) expect([given, came(...given)]).toEqual([given, false]);
  // with https nobody answers but who has a certificate for that name, and what is no site has come from none
  for (const given of [["https://example.com/", "192.168.0.9", 443], ["https://example.com/", "127.0.0.1", 7890], ["https://example.com/"], ["about:blank"], ["chrome-error://chromewebdata/"], ["blob:http://example.com/1f"]] as From[]) expect([given, came(...given)]).toEqual([given, true]);
});

it("goes by where every document has come from where nobody can ask where a name leads, and has its site asked for one of which that was not said", async () => {
  const asked: string[] = [], at: Record<string, string> = { "https://site.example.com:8443": "93.184.216.34", "https://six.example.com": "[2606:4700::1111]", "https://near.example.com": "192.168.0.9", "https://mine.example.com": "[fd7a:115c:a1e0::1]" };
  const { named, leads, came, asks } = sites({ answers: async (origin) => { asked.push(origin); return at[origin]; } }, { allows: ["trial.example.com"] });
  expect([named("https://example.com/"), named("http://192.168.0.1/"), named("https://app.ovis.sh/"), named("https://router/"), await leads("https://example.com/")]).toEqual([true, false, false, false, true]);
  for (const given of [
    ["https://example.com/", "93.184.216.34", 443], ["https://example.com/", "[2606:4700::1111]", 8443], ["http://example.com/", "93.184.216.34", 80], ["about:blank"], ["blob:https://example.com/1f"], ["https://trial.example.com/"], ["http://trial.example.com/", "127.0.0.1", 80],
  ] as [string, string?, number?][]) expect([given, came(...given)]).toEqual([given, true]);
  // nobody has said, or it is that computer, its networks, or another PC of theirs: with https too
  for (const given of [["https://example.com/"], ["https://example.com/", "", 0], ["https://example.com/", "127.0.0.1", 7890], ["https://example.com/", "192.168.0.9", 443], ["https://example.com/", "[fd7a:115c:a1e0::1]", 443], ["http://example.com/", "[2606:4700::1111]", 80], ["http://example.com/", "93.184.216.34", 3128], ["http://example.com/"]] as [string, string?, number?][]) expect([given, came(...given)]).toEqual([given, false]);
  expect(await Promise.all(["https://site.example.com:8443/a?b#c", "https://six.example.com/", "https://near.example.com/", "https://mine.example.com/", "https://none.example.com/", "http://site.example.com/"].map((url) => asks!(url)))).toEqual([true, true, false, false, false, false]);
  expect(asked).toEqual([...Object.keys(at), "https://none.example.com"]);
  expect(sites(placeOf()).asks).toBeUndefined();
});

it("takes nothing there by plain http that has come by IPv6: each device at home has such an address, and nobody says which", async () => {
  const { named, came, asks } = sites({ answers: async () => "[2001:4860:1:2::9]" }), six = "[2001:4860:1:2::9]", four = "93.184.216.34";
  expect([named(`http://${six}/`), named(`https://${six}/`), named(`http://${four}/`)]).toEqual([false, true, true]);
  expect([came("http://example.com/", six, 80), came("https://example.com/", six, 443), came("http://example.com/", four, 80)]).toEqual([false, true, true]);
  // an address of IPv4 in one of IPv6 is that
  expect([came("http://example.com/", "[64:ff9b::5db8:d822]", 80), came("http://example.com/", "[64:ff9b::c0a8:1]", 80), await asks!("https://example.com/")]).toEqual([true, false, true]);
  // where the networks of that computer are known, it goes by those
  const known = sites(placeOf());
  expect([known.came("http://example.com/", "[2606:4700::1111]", 80), known.came("http://example.com/", "[2001:4860:1:2::9]", 80)]).toEqual([true, false]);
});

it("lets a trial's own site through, and nothing beside it", async () => {
  const { named, leads, came } = sites(placeOf(), { allows: ["100.106.1.2"] });
  expect([named("http://100.106.1.2:17690/"), await leads("http://100.106.1.2:17690/"), named("http://100.106.1.3/")]).toEqual([true, true, false]);
  expect([came("http://100.106.1.2:17690/", "100.106.1.2", 17_690), came("http://100.106.1.2:17690/"), came("http://100.106.1.3/", "100.106.1.3", 80)]).toEqual([true, true, false]);
});
