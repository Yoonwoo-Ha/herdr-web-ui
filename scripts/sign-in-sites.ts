/**
 * Two made-up sites for the live scripts: a shop, and the accounts that it signs people in with, as "Sign in with …" of a
 * real one does. That goes on in a window of the shop's page, which asks who they are and remembers it, and closes itself
 * once the shop was told: by a page of the shop that the accounts lead back to (`#leads`), or by the accounts themselves,
 * from their own origin (`#tells`). The two are at origins of their own, and each is another site to the other.
 */
const page = (title: string, body: string): Response => new Response(`<!doctype html><meta charset="utf-8"><title>${title}</title><style>
  body { margin: 0; font: 16px "Noto Sans KR", sans-serif; color: #1c2430; background: #f4f6fb; } body > :not(form), form > * { position: absolute; left: 20px; width: 320px; box-sizing: border-box; margin: 0; }
  h1 { top: 24px; font-size: 22px; } p { top: 66px; color: #4b5565; } input, button { height: 44px; border: 1px solid #cfd5de; border-radius: 8px; padding: 0 12px; background: #fff; font: inherit; }
  :nth-child(1 of input, button) { top: 110px; } :nth-child(2 of input, button) { top: 166px; } #go { top: 222px; border: 0; background: #1d4fd7; color: #fff; }
</style>${body}`, { headers: { "content-type": "text/html; charset=utf-8" } });

export interface SignInSites {
  /** Where each of them begins. */
  readonly shop: string;
  readonly accounts: string;
  /** Who signed in at the shop, and which origin told it that. */
  readonly signed: readonly { readonly name: string; readonly told: string }[];
  /** The accounts know nobody any more. */
  forget(): void;
  stop(): Promise<void>;
}

export function signInSites(): SignInSites {
  /** Who each cookie and each code is of: a code serves once. */
  const cookies = new Map<string, string>(), codes = new Map<string, string>(), signed: { name: string; told: string }[] = [];
  const accounts = Bun.serve({
    hostname: "localhost", port: 0,
    async fetch(request) {
      const { searchParams } = new URL(request.url), given = request.method === "POST" ? new URLSearchParams(await request.text()) : undefined;
      const known = cookies.get(/who=([\w-]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? ""), name = given?.get("password") === "hunter2" ? given.get("name") : known;
      if (!name) return page("Example accounts", `<h1>Example accounts</h1><p>${given ? "Wrong password" : "Sign in to go on to Shop"}</p><form method="post"><input id="name" name="name" placeholder="Name" autocomplete="off" autofocus><input id="password" name="password" type="password" placeholder="Password"><button id="go">Sign in</button></form>`);
      const cookie = crypto.randomUUID(), code = crypto.randomUUID(), back = searchParams.get("back")!, state = searchParams.get("state")!;
      cookies.set(cookie, name);
      codes.set(code, name);
      const answer = searchParams.get("by") === "tells"
        ? page("Example accounts", `<script>opener.postMessage(${JSON.stringify({ code, state })}, ${JSON.stringify(new URL(back).origin)}); close();</script>`)
        : new Response(null, { status: 303, headers: { location: `${back}?${new URLSearchParams({ code, state })}` } });
      answer.headers.set("set-cookie", `who=${cookie}; HttpOnly; SameSite=Lax; Path=/`);
      return answer;
    },
  });
  const theirs = `http://localhost:${accounts.port}`;
  const shop = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/signed") {
        const { code, told } = await request.json() as { code: string; told: string }, name = codes.get(code);
        if (!name || !codes.delete(code)) return new Response("No such code", { status: 403 });
        signed.push({ name, told });
        return new Response(name);
      }
      if (pathname === "/back") return page("Shop", `<script>const given = new URLSearchParams(location.search); opener.postMessage({ code: given.get("code"), state: given.get("state") }, location.origin); close();</script>`);
      return page("Shop", `<h1>Shop</h1><p id="who" role="status">Nobody is signed in</p><button id="leads">Sign in with Example</button><button id="tells">Sign in with Another</button>
<script>
  let state, window_;
  for (const by of ["leads", "tells"]) document.getElementById(by).onclick = () => {
    state = crypto.randomUUID();
    // empty at first, as many open theirs: the press is what allows it, and where it goes may come later
    window_ = open("", "sign-in", "popup,width=480,height=560");
    window_.location = "${theirs}/in?" + new URLSearchParams({ by, state, back: location.origin + "/back" });
    const closes = setInterval(() => { if (window_.closed) { clearInterval(closes); document.title = "Shop, and its window is closed"; } }, 50);
  };
  addEventListener("message", async ({ origin, data }) => {
    if (data.state !== state || ![location.origin, "${theirs}"].includes(origin)) return;
    who.textContent = await (await fetch("/signed", { method: "POST", body: JSON.stringify({ code: data.code, told: origin }) })).text() + " is signed in";
  });
</script>`);
    },
  });
  return { shop: `http://127.0.0.1:${shop.port}`, accounts: theirs, signed, forget: () => cookies.clear(), stop: async () => { await Promise.all([shop.stop(true), accounts.stop(true)]); } };
}
