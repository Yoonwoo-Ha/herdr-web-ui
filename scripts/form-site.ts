/**
 * A made-up order form for the live scripts, that asks what forms do: before it pays (`#pays`, a `confirm`), for a name
 * (`#names`, a `prompt`), again and again (`#greets`, an `alert` after each other), and, once something is written in its
 * note, whether it may be left. It has a list (`#where`), a date (`#day`), a colour (`#tint`) and files (`#cv`), and another
 * list and another file in a frame of another site, which it shows larger than that is. Of two more lists several can be
 * chosen: one opens (`#extras`), one stands open (`#days`). What came of it stands in `#says`, and is told to `said`: of a
 * file its name and what it says, by which it was read, and of all keys F2. It has one to save as well (`#receipt`). Its
 * terms (`/terms`, and the link `#terms`, in a window) ask for a yes before anything else. At the address `#hurries` that
 * window comes by itself a moment after somebody was to pick a file, and at `#asks` the page itself asks something then.
 */
const LOOK = String.raw`<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; font: 16px "Noto Sans KR", sans-serif; color: #1c2430; background: #f4f6fb; } body > * { position: absolute; left: 20px; box-sizing: border-box; margin: 0; }
  button, input, select, iframe { width: 320px; height: 40px; border: 1px solid #cfd5de; border-radius: 8px; padding: 0 12px; background: #fff; font: inherit; }
</style><script>const filesOf = async ({ files }) => (await Promise.all([...files].map(async (file) => file.name + " says " + await file.text()))).join(", ");</script>`;
const FORM = (beside: string): string => String.raw`${LOOK}<title>Order</title><style>
  h1 { top: 24px; font-size: 22px; } #says { top: 66px; color: #4b5565; }
  #pays { top: 110px; background: #1d4fd7; border: 0; color: #fff; } #names { top: 160px; } #greets { top: 210px; } #note { top: 260px; }
  #where { top: 310px; } #day { top: 360px; } #tint { top: 410px; padding: 4px; } #days, #extras { left: 360px; width: 180px; } #days { top: 20px; height: 80px; } #days option { height: 24px; } #extras { top: 110px; } #terms { left: 360px; top: 270px; }
  iframe { top: 460px; width: 256px; height: 72px; border: 0; padding: 0; transform: scale(1.25); transform-origin: 0 0; } #cv { top: 560px; padding: 6px; } #receipt { top: 614px; }
</style><h1>Order</h1><p id="says" role="status">Nothing yet</p><button id="pays">결제하기</button><button id="names">받는 분</button><button id="greets">Hello</button><input id="note" placeholder="Note" autocomplete="off">
<select id="where"><option value="" selected disabled>받을 곳<optgroup label="수도권"><option>서울<option>인천<option>수원</optgroup><optgroup label="그 밖에"><option>대전<option>부산<option disabled>제주</optgroup></select>
<input id="day" type="date" value="2026-12-27" min="2026-12-01"><input id="tint" type="color" value="#1d4fd7"><iframe src="${beside}"></iframe><input id="cv" type="file" accept=".pdf" multiple><a id="receipt" href="/receipt" target="_blank">영수증 받기</a>
<select id="extras" multiple size="1"><option selected>포장<option>카드<option selected>리본<option disabled>꽃</select><select id="days" multiple><option>월요일<option>화요일<option>수요일</select><a id="terms" href="/terms" target="_blank">약관</a>
<script>
  const say = (what) => { says.textContent = what; fetch("/said", { method: "POST", body: what }); };
  pays.onclick = () => say(confirm("30,000원을 결제할까요?\n결제한 뒤에는 되돌릴 수 없어요.") ? "Paid" : "Not paid");
  names.onclick = () => say("For " + prompt("받는 분 이름", "김한빛"));
  greets.onclick = () => { for (let n = 1; ; n++) alert("Hello " + n); };
  note.oninput = () => { onbeforeunload = (event) => event.preventDefault(); };
  for (const field of [where, day, tint]) field.onchange = () => say(field.id + " " + field.value);
  for (const field of [extras, days]) field.onchange = ({ isTrusted }) => say([field.id, ...[...field.selectedOptions].map(({ label }) => label), ...isTrusted ? [] : ["untrusted"]].join(" "));
  onkeydown = ({ key }) => { if (key === "F2") say(key); };
  cv.onchange = async () => say("cv " + await filesOf(cv));
  cv.oncancel = () => say("no cv");
  cv.onclick = () => { if (location.hash === "#hurries") setTimeout(open, 1000, "/terms", "terms"); if (location.hash === "#asks") setTimeout(() => confirm("이 파일로 할까요?"), 300); };
  onmessage = ({ data }) => say("beside " + data);
  onload = () => { fetch("/loaded", { method: "POST" }); };
</script>`;
const TERMS = String.raw`${LOOK}<title>Terms</title><p id="agreed" role="status"></p><script>const yes = confirm("약관에 동의할까요?"); agreed.textContent = yes ? "Agreed" : "Not agreed";</script>`;
const BESIDE = String.raw`${LOOK}<style>body > * { left: 0; width: 256px; height: 32px; } input { top: 40px; padding: 2px; }</style><select><option>오전<option>오후</select><input type="file">
<script>
  document.querySelector("select").onchange = ({ target }) => parent.postMessage(target.value, "*");
  document.querySelector("input").onchange = async ({ target }) => parent.postMessage(await filesOf(target), "*");
</script>`;

export interface FormSite {
  readonly url: string;
  /** all that came of it, the newest last */
  readonly said: readonly string[];
  /** how often it has come, whole */
  readonly loads: number;
  stop(): Promise<void>;
}

export function formSite(): FormSite {
  const said: string[] = [];
  let loads = 0;
  const site = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request, server): Promise<Response> {
      const { pathname } = new URL(request.url);
      if (pathname === "/said") { said.push(await request.text()); return new Response(); }
      if (pathname === "/loaded") { loads += 1; return new Response(); }
      if (pathname === "/receipt") return new Response("30,000원", { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent("영수증 12/27.pdf")}` } });
      return new Response(pathname === "/beside" ? BESIDE : pathname === "/terms" ? TERMS : FORM(`http://localhost:${server.port}/beside`), { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  });
  return { url: `http://127.0.0.1:${site.port}/`, said, get loads() { return loads; }, stop: () => site.stop(true) };
}
