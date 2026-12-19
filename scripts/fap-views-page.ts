import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { appContext } from "./app-context.ts";
import type { BrowserDriver, ThreadHandle } from "../packages/sdk/index.ts";

export function demoPage(request: Request) {
  const path = new URL(request.url).pathname;
  const green = path === "/agy";
  const tasks = green ? ["Open catalog", "Check search", "Verify basket"] : ["Load checkout", "Check address", "Verify totals"];
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Ovis fixture</title>
<style>
*{box-sizing:border-box}body{margin:0;background:${green ? "#edf6f3" : "#f2f1fa"};color:#1e2933;font:26px system-ui}
main{max-width:1000px;margin:84px auto;background:white;padding:60px 72px;border:1px solid #15293620;border-radius:32px}
header,li,footer{display:flex;align-items:center;justify-content:space-between;gap:25px}
header{font-size:24px;letter-spacing:.12em;color:#506070}h1{margin:18px 0 32px;font-size:57px;font-weight:650;letter-spacing:-.04em}
ul{margin:0;padding:0}li{padding:17px 0;border-top:1px solid #e3e8ee;font-size:30px}
li::after{content:"○";color:#b3bcc6}li.done::after{content:"✓";color:var(--color)}footer{margin-top:34px}
b{color:var(--color)}button{background:var(--color);color:white;cursor:pointer;border:0;border-radius:14px;padding:16px 30px;font:600 26px system-ui}
</style><body style="--color:${green ? "#10765d" : "#6653ba"}"><main><header>OVIS / BROWSER LAB <b>${green ? "01" : "02"}</b></header>
<h1>${green ? "Storefront review" : "Checkout review"}</h1><ul>${tasks.map(name => "<li>" + name + "</li>").join("")}</ul>
<footer><b id="count">0 / 3</b><button id="next">Next step →</button></footer></main>
<script>let n=0;document.getElementById("next").onclick=()=>{n=(n+1)%4;document.querySelectorAll("li").forEach((e,i)=>e.classList.toggle("done",i<n));document.getElementById("count").textContent=n+" / 3"}</script></body></html>`,
  { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

interface Target { thread: ThreadHandle; driver: BrowserDriver }

/** Use two real browser contexts. The test window contains generated pixels only. */
export async function checkLab(url: string, first: Target, second: Target) {
  const executablePath = process.env["OVIS_CHROME_PATH"];
  assert.ok(executablePath);
  const browser = await chromium.launch({ executablePath, chromiumSandbox: process.env["OVIS_BROWSER_NO_SANDBOX"] !== "1" });
  try {
    const open = async (width: number) => {
      const context = await appContext(browser, { viewport: { width, height: 910 } });
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      await page.addInitScript(() => {
        localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", renderer: "dom" }));
        Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", { value: () => {
          const canvas = document.createElement("canvas");
          canvas.width = 640;
          canvas.height = 360;
          const ctx = canvas.getContext("2d")!;
          const paint = () => {
            ctx.fillStyle = "#152239";
            ctx.fillRect(0, 0, 640, 360);
            ctx.fillStyle = "#71d4bc";
            ctx.font = "bold 20px sans-serif";
            ctx.fillText("OVIS  /  SHARED WINDOW", 47, 84);
            ctx.fillStyle = "white";
            ctx.font = "bold 40px sans-serif";
            ctx.fillText("Desktop preview", 46, 158);
            ctx.font = "23px monospace";
            ctx.fillText(new Date().toISOString().slice(11, 19) + " UTC", 47, 212);
            ctx.fillStyle = "#71d4bc";
            ctx.fillRect(47, 275, 540 * (Date.now() % 8000) / 8000, 8);
          };
          paint();
          const timer = setInterval(paint, 250);
          const stream = canvas.captureStream(5);
          stream.getVideoTracks()[0]!.addEventListener("ended", () => clearInterval(timer));
          return Promise.resolve(stream);
        } });
      });
      await page.goto(url);
      await page.getByTestId("fap-live-toggle").click();
      await page.locator("[data-live-thread] .browser-control img").waitFor();
      return page;
    };
    await first.driver.click("#next");
    const owner = await open(1280);
    const surface = owner.locator("[data-live-thread] .browser-control-page");
    await surface.click({ position: { x: 12, y: 12 } });
    await owner.locator('[data-live-thread] [data-holder="person"]').waitFor();
    await assert.rejects(first.driver.click("#next"), { code: "browser_control_paused" });
    await owner.getByRole("button", { name: "Let the agent continue" }).first().click();
    await owner.locator('[data-live-thread] [data-holder="agent"]').waitFor();
    await first.driver.click("#next");
    console.log("PASS browser takeover and hand-back");
    await owner.locator("[data-live-thread] input[type=checkbox]").check();
    await owner.getByRole("button", { name: "Share a window or screen" }).click();
    await owner.getByRole("button", { name: "Stop sharing" }).waitFor();
    const viewer = await open(390);
    await viewer.getByRole("button", { name: "Watch shared screen" }).click();
    await viewer.waitForFunction(() => document.querySelector<HTMLImageElement>("[data-testid=view-preview]")?.naturalWidth === 640);
    assert.ok(await viewer.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    const evidence = process.env["OVIS_VIEW_EVIDENCE"];
    if (evidence) await viewer.getByTestId("fap-surface").screenshot({ path: join(evidence, "phone-preview.png") });
    await owner.getByRole("button", { name: "Stop sharing" }).click();
    await viewer.locator("[data-testid=view-preview]").waitFor({ state: "detached" });
    console.log("PASS local preview and revocation in a phone viewport");
    await owner.getByTestId("fap-directory-tab").click();
    await owner.locator('[data-thread-id="' + second.thread.id + '"]').click();
    await owner.getByTestId("fap-live-toggle").click();
    await owner.locator('[data-live-thread="' + second.thread.id + '"] .browser-control img').waitFor();
    await owner.locator('[data-live-thread="' + first.thread.id + '"] .browser-control img').waitFor();
    assert.equal(await owner.locator("[data-live-thread]").count(), 2);
    if (await owner.getByTestId("fap-surface").getAttribute("data-docked") === "true") await owner.getByTestId("fap-dock").click();
    if (evidence) await owner.getByTestId("fap-surface").screenshot({ path: join(evidence, "two-workers.png") });
    console.log("PASS two simultaneous live workers");
  } finally { await browser.close(); }
}
