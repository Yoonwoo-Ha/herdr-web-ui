import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { appContext } from "./app-context.ts";
import { chromePath } from "./chrome-path.ts";

test("the browser carries a shell command across reload and returns to the list on Back", async () => {
  const browser = await chromium.launch({ executablePath: chromePath(), args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    const context = await appContext(browser);
    const page = await context.newPage();
    const output = await Bun.build({ entrypoints: ["./src/lib/relay/shellRoute.ts"], target: "browser" });
    const js = await output.outputs[0]!.text();
    await page.route("https://fixture.test/**", (route) => {
      if (route.request().url().endsWith("/route.js")) return route.fulfill({ contentType: "text/javascript", body: js });
      return route.fulfill({ contentType: "text/html", body: `<button id="go">go</button><output></output><script type="module">
        import {shellRoute, setShellRoute, goToShell} from '/route.js';
        const draw = () => document.querySelector('output').textContent = JSON.stringify(shellRoute());
        window.addEventListener('pageshow', draw); window.addEventListener('popstate', draw);
        window.addEventListener('hashchange', () => document.body.dataset.fragment = location.hash);
        document.querySelector('button').onclick = () => {
          if (location.pathname !== '/') { goToShell(location.pathname + '#join', true); return; }
          setShellRoute({visited:true, launchedPc:'pc'});
          localStorage.clear(); sessionStorage.clear();
          goToShell('/s/pc/', false);
        };
        document.body.dataset.path = location.pathname; draw();
      </script>` });
    });
    await page.goto("https://fixture.test/");
    await page.locator("#go").click();
    await page.locator('body[data-path="/s/pc/"]').waitFor({ timeout: 3000 });
    expect(await page.evaluate(() => history.state.ovisRoute)).toEqual({ visited: true, launchedPc: "pc" });
    await page.locator("#go").click();
    await page.locator('body[data-fragment="#join"]').waitFor({ timeout: 3000 });
    await page.goBack();
    await page.waitForFunction(() => location.pathname === "/" && history.state?.ovisRoute?.list === true, null, { timeout: 3000 });
    expect(new URL(page.url()).hash).toBe("#my-pcs");
    await page.reload();
    await page.locator('body[data-path="/"]').waitFor({ timeout: 3000 });
    expect(await page.evaluate(() => history.state.ovisRoute)).toEqual({ visited: true, list: true });
  } finally { await browser.close(); }
}, 15000);
