/**
 * A form with a draft in it. `held` writes itself anew from what it was told, as React does: a change that it has not heard of is
 * taken back. `rich` is one that is written in place, and `keys` keeps its shortcuts and what a person marks to itself. `one` and `two` are
 * parts of one editor, `writes` writes by itself what it is sent, and `inner` is an editor in another one. The others are not replaced: `outer` and `holds` as what is in them would go too, `shuts` as it lets nobody write by then, `deaf` and `stern` as they take nothing, `back` as it puts back what it had, the `first` one as another has its place, `list`, `day` and `fixed` as they are no such field, `leads` gives the keyboard to another one, and
 * `moves` marks nothing for long.
 */
export const DRAFT = String.raw`<!doctype html><meta charset="utf-8"><title>Draft</title><style>body > * { display: block; box-sizing: border-box; width: 400px; height: 60px; margin: 10px; font: 16px sans-serif; }</style>
<input id="line" value="old line"><textarea id="area">old one
old two</textarea><input id="held"><div id="rich" contenteditable><p>old <b>bold</b></p><p>second</p></div><textarea id="keys">old keys</textarea><input id="empty"><div id="shade"></div><input id="mail" type="email" value="a@xn--bcher-kva.de"><input id="many" type="number" value="12"><input id="secret" type="password" value="old secret">
<div id="editor" contenteditable><p id="one">old one</p><p id="two">old two</p></div><div id="outer" contenteditable><p>old outer</p><div id="inner" contenteditable style="width: 80px">old inner</div></div><div id="holds" contenteditable>A<span contenteditable="false"><input value="keep"></span>B</div><pre id="spaces" contenteditable>  old</pre><input id="shuts" value="old shuts"><input class="first" value="A"><input class="first" type="password" value="saved">
<div id="writes" contenteditable>old writes</div><form id="sends"><input id="deaf" value="old deaf"></form><form id="cuts"><input id="short" maxlength="2" value="ab"></form><form id="returns"><input id="back" value="old back"></form><div id="stern" contenteditable>old stern</div><p id="error"></p>
<select id="list" multiple><option>a</option><option>b</option></select><input id="day" type="date" value="2026-01-02"><input id="fixed" readonly value="old fixed">
<input id="leads" value="old leads"><input id="other" value="old other"><form id="form"><input id="moves" value="old moves"></form>
<script>
  const tell = (id, text) => fetch("/heard", { method: "POST", body: JSON.stringify({ n: n++, type: "draft", id, page: "/draft", text }) }), own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  let n = 0, state = "old state", known = state;
  // as React's own: what a script writes there is known already, and is no change
  Object.defineProperty(held, "value", { get() { return own.get.call(this); }, set(text) { known = text; own.set.call(this, text); } });
  held.value = state;
  held.addEventListener("input", () => { const now = own.get.call(held); if (now !== known) { known = now; state = now; } });
  setInterval(() => { if (held.value !== state) held.value = state; }, 5);
  keys.addEventListener("keydown", (e) => { if (e.ctrlKey || e.metaKey) e.preventDefault(); });
  keys.addEventListener("selectstart", (e) => e.preventDefault());
  leads.addEventListener("click", () => other.focus());
  moves.addEventListener("select", () => moves.setSelectionRange(0, 0));
  shuts.addEventListener("select", () => { shuts.readOnly = true; });
  document.querySelector(".first").addEventListener("click", (e) => { e.target.nextElementSibling.focus(); e.target.remove(); });
  document.querySelector(".first[type=password]").addEventListener("input", () => tell("first", "written"));
  shade.attachShadow({ mode: "open" }).innerHTML = '<input aria-label="Shadowed" value="old shadowed">';
  shade.shadowRoot.firstChild.addEventListener("input", (e) => { e.stopPropagation(); tell("shadowed", e.target.value); });
  for (const one of [form, sends, returns, cuts]) one.addEventListener("submit", (e) => { e.preventDefault(); tell("form", "submitted"); });
  deaf.addEventListener("beforeinput", (e) => e.preventDefault());
  back.addEventListener("input", () => { back.value = "old back"; });
  stern.addEventListener("beforeinput", (e) => { e.preventDefault(); error.textContent = "Too long"; });
  stern.addEventListener("keydown", (e) => { if (e.key === "Enter") tell("stern", "sent"); });
  writes.addEventListener("beforeinput", (e) => { e.preventDefault(); writes.textContent = e.data; tell("writes", e.data); });
  list.addEventListener("change", () => tell("list", "changed"));
  for (const one of document.querySelectorAll("[id]")) one.addEventListener("input", () => tell(one.id, one.id === "held" ? state : one.value ?? one.innerText));
</script>`;
