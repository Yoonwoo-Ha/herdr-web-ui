import { useEffect, useRef, useState } from "react";
import { type CollieAbout, Changed, type Pane, PutAway, PutAways } from "../../protocol/v1.ts";
import { BTN, BTN_PRIMARY } from "../buttons.ts";
import { go } from "../go.ts";
import { FACES, MARKS } from "../marks.ts";
import { PATIENCE_MS, uuid } from "../outbox.ts";
import type { PcView } from "../pc.ts";
import { linkTo } from "../pcs.ts";
import { Sure } from "../sure.tsx";
import { Window } from "../window.tsx";
import { fetch } from "../way.ts";
import { language, t } from "../words.ts";
import { COLLIE } from "../../protocol/v1-first.ts";

const WORDS = {
  en: { others: "Another Collie is at work. Make this one once it is done.", anew: "New Collie", change: "Name, purpose and face", face: "Face", faces: { brown: "Brown", gray: "Gray", gold: "Gold", black: "Black" }, name: "Name", named: "For example: Budget helper", about: "What it is for (may stay empty)", aboutHint: "For example: Gather the receipts and answer briefly", samples: ["Budget", "Homework", "Travel plans"], own: "Its memory and conversations are its own.", later: "It hears of it with its next conversation.", make: "Make", save: "Save", on: "On", failed: "That did not work. Try again.", unsure: "No answer from the PC. It may be done all the same: look before you try again.", away: (name: string) => `Put ${name} away?`, awayText: "It leaves the list and its program ends. Its notes stay on the PC, in the folder named here:", awayYes: "Put away", working: "It is still working. Wait for it, or stop it first.", question: "It waits for your answer first.", gone: "Put away before" },
  ko: { others: "다른 콜리가 일하고 있어요. 끝난 뒤에 만들어 주세요.", anew: "새 콜리", change: "이름, 맡길 일, 얼굴", face: "얼굴", faces: { brown: "갈색", gray: "회색", gold: "금색", black: "검정" }, name: "이름", named: "예: 가계부 도우미", about: "맡길 일 (비워 둬도 돼요)", aboutHint: "예: 영수증을 모으고 짧게 답해 줘", samples: ["가계부 정리", "아이 숙제", "여행 준비"], own: "기억과 대화는 이 콜리만의 것으로 따로 보관돼요.", later: "다음 대화부터 알게 돼요.", make: "만들기", save: "저장", on: "PC", failed: "안 됐어요. 다시 해 보세요.", unsure: "PC의 답이 없어요. 이미 됐을 수 있으니, 확인한 뒤 다시 해 보세요.", away: (name: string) => `${name} 치우기`, awayText: "목록에서 빠지고 프로그램이 꺼져요. 적어 둔 것은 PC의 이 폴더에 그대로 남아요:", awayYes: "치우기", working: "아직 일하고 있어요. 끝나길 기다리거나 먼저 멈추세요.", question: "질문에 먼저 답해 주세요.", gone: "전에 치운 콜리" },
  ja: { others: "ほかのコリーが作業中です。終わってから作成してください。", anew: "新しいコリー", change: "名前、任せること、顔", face: "顔", faces: { brown: "茶色", gray: "灰色", gold: "金色", black: "黒" }, name: "名前", named: "例: 家計簿の手伝い", about: "任せること（空欄でもかまいません）", aboutHint: "例: レシートを集めて、短く答えて", samples: ["家計簿", "子どもの宿題", "旅行の準備"], own: "記憶と会話は、このコリーだけのものとして別に保管されます。", later: "次の会話から伝わります。", make: "作成", save: "保存", on: "PC", failed: "できませんでした。もう一度お試しください。", unsure: "PC から応答がありません。すでに完了している可能性があります。確認してからもう一度お試しください。", away: (name: string) => `${name} を片付けますか？`, awayText: "一覧から外れ、プログラムが終了します。メモは PC の次のフォルダーに残ります：", awayYes: "片付ける", working: "まだ作業中です。終わるのを待つか、先に停止してください。", question: "先に質問に答えてください。", gone: "以前に片付けたコリー" },
  zh: { others: "另一只柯利正在工作。请等它完成后再创建。", anew: "新柯利", change: "名字、交给它的事和头像", face: "头像", faces: { brown: "棕色", gray: "灰色", gold: "金色", black: "黑色" }, name: "名字", named: "例如：记账助手", about: "交给它的事（可以留空）", aboutHint: "例如：收集收据，并简短回答", samples: ["记账", "孩子的作业", "旅行准备"], own: "记忆和对话只属于这只柯利，单独保存。", later: "从下一次对话起生效。", make: "创建", save: "保存", on: "电脑", failed: "未成功，请重试。", unsure: "电脑没有回应。可能已经完成，请先确认再重试。", away: (name: string) => `收起 ${name}？`, awayText: "它会离开列表，程序也会结束。笔记保留在电脑的此文件夹中：", awayYes: "收起", working: "它仍在工作。请等待其完成，或先停止。", question: "请先回答它的问题。", gone: "以前收起的柯利" },
}[language];
const FIELD = "mt-1 h-10 w-full rounded-md border border-line-strong bg-input px-3 text-base text-text outline-none focus:border-accent touch:h-11 touch:text-field", LABEL = "block text-xs text-dim";

/** What became of it: the answer, the word of a refusal, or null where nobody knows. */
async function ask(address: string, path: string, body?: object): Promise<{ said: unknown } | { why: string } | null> {
  try {
    const answer = await fetch(`${address}/v1/collies${path}`, { ...body && { method: "POST", body: JSON.stringify(body) }, signal: AbortSignal.timeout(PATIENCE_MS) }), said: unknown = await answer.json().catch(() => null);
    return answer.ok ? { said } : answer.status >= 502 ? null : { why: (said as { error?: { code?: string } } | null)?.error?.code ?? "failed" };
  } catch { return null; }
}

/** Makes a Collie on one of these PCs, or gives the one of `pane` another name, purpose or face. */
export function CollieWindow({ pcs, pane, onClose }: { pcs: readonly PcView[]; pane?: Pane; onClose: () => void }) {
  const is = pane?.collie, [at, setAt] = useState(pcs[0]!.address), [face, setFace] = useState(is?.face ?? FACES[0]!), [busy, setBusy] = useState(false), [said, say] = useState(""), [away, setAway] = useState<PutAway[]>([]), form = useRef<HTMLFormElement>(null);
  // the same press again, after an answer that was lost, makes no second one
  const request = useRef(uuid());
  useEffect(() => {
    let left = false;
    // those of the PC before are not this one's
    setAway([]);
    if (!pane) void ask(at, "").then((answer) => { if (!left) setAway(answer && "said" in answer ? PutAways.safeParse(answer.said).data?.away ?? [] : []); });
    return () => { left = true; };
  }, [at, pane === undefined]);
  const submit = async (): Promise<void> => {
    const given = new FormData(form.current!), text = (key: string): string => { const value = given.get(key); return typeof value === "string" ? value.trim() : ""; }, about: CollieAbout = { name: text("name"), about: text("about"), face };
    if (!about.name || busy) return;
    say("");
    setBusy(true);
    const answer = await ask(at, pane ? `/${pane.id}` : "", pane ? about : { ...about, request: request.current }), made = answer && "said" in answer ? Changed.safeParse(answer.said).data?.pane : undefined;
    setBusy(false);
    if (!made) return say(!answer ? WORDS.unsure : "why" in answer && answer.why === "working" ? WORDS.others : WORDS.failed);
    onClose();
    const pc = pcs.find(({ address }) => address === at);
    if (!pane && pc) go(linkTo(pc, made));
  };
  return <Window title={pane ? WORDS.change : WORDS.anew} busy={busy} onClose={onClose} foot={<>
    <button type="button" className={BTN} disabled={busy} onClick={onClose}>{t.cancel}</button>
    <button type="submit" form="collie" className={BTN_PRIMARY} disabled={busy}>{pane ? WORDS.save : WORDS.make}</button>
  </>}>
    <form id="collie" ref={form} className="min-h-0 overflow-y-auto overscroll-contain px-5 pt-1 pb-5" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <fieldset><legend className={LABEL}>{WORDS.face}</legend>
        <div className="mt-1.5 grid grid-cols-4 gap-2">{FACES.map((one) => <label key={one} className="grid cursor-pointer justify-items-center gap-0.5 rounded-lg border border-line bg-box pt-2 pb-1.5 text-xs text-dim has-checked:border-accent has-checked:bg-row has-checked:font-semibold has-checked:text-strong has-checked:shadow-[inset_0_0_0_1px_var(--accent)] has-focus-visible:outline-2 has-focus-visible:outline-accent">
          <input type="radio" name="face" value={one} checked={one === face} onChange={() => setFace(one)} className="sr-only" />
          <i aria-hidden className="size-8" dangerouslySetInnerHTML={{ __html: MARKS.get(`collie-${one}`)! }} />{WORDS.faces[one as keyof typeof WORDS.faces]}</label>)}</div>
      </fieldset>
      <label className={`mt-4 ${LABEL}`}>{WORDS.name}<input name="name" required autoFocus maxLength={40} autoComplete="off" defaultValue={is?.name ?? ""} placeholder={WORDS.named} className={FIELD} /></label>
      {!pane && <div className="mt-1.5 flex flex-wrap gap-1.5">{WORDS.samples.map((one) => <button key={one} type="button" onClick={() => { const name = form.current!.elements.namedItem("name"); if (name instanceof HTMLInputElement) { name.value = one; name.focus(); } }} className="h-7.5 rounded-md bg-key px-2.5 text-xs font-medium text-text hover:bg-hover hover:text-strong touch:h-10">{one}</button>)}</div>}
      <label className={`mt-4 ${LABEL}`}>{WORDS.about}<textarea name="about" rows={1} maxLength={500} defaultValue={is?.about ?? ""} placeholder={WORDS.aboutHint} className={`${FIELD} field-sizing-content h-auto max-h-32 min-h-10 resize-none py-2 touch:h-auto touch:min-h-11`} /></label>
      {pcs.length > 1 && <label className={`mt-4 ${LABEL}`}>{WORDS.on}<select value={at} onChange={({ target }) => setAt(target.value)} className={FIELD}>{pcs.map(({ address, name }) => <option key={address} value={address}>{name}</option>)}</select></label>}
      <p className="mt-3 text-xs text-dim">{pane ? WORDS.later : WORDS.own}</p>
      {said && <p role="alert" className="mt-2 text-blocked">{said}</p>}
      {away.length > 0 && <details className="mt-4 text-xs text-dim"><summary className="cursor-pointer">{WORDS.gone}</summary><ul className="mt-1">{away.map(({ id, name, folder }) => <li key={id} className="py-1 wrap-anywhere"><span className="text-text">{name}</span><br /><code className="select-text">{folder}</code></li>)}</ul></details>}
    </form>
  </Window>;
}

/** Puts one away, once somebody has said yes: where its notes are is said before. */
export function Away({ pc, pane, onClose }: { pc: PcView; pane: Pane; onClose: () => void }) {
  const [busy, setBusy] = useState(false), [said, say] = useState<string | null>(null);
  const act = async (): Promise<void> => {
    setBusy(true);
    const answer = await ask(pc.address, `/${pane.id}/gone`, {});
    setBusy(false);
    // one that is gone already is what they wanted
    if (answer && ("said" in answer ? PutAway.safeParse(answer.said).success : answer.why === "gone")) { onClose(); return go(linkTo(pc, COLLIE), true); }
    say(!answer ? WORDS.unsure : "why" in answer && (answer.why === "working" || answer.why === "question") ? WORDS[answer.why] : WORDS.failed);
  };
  return <Sure title={WORDS.away(pane.title)} text={`${WORDS.awayText} ${pane.folder}`} said={said} yes={WORDS.awayYes} busy={busy} act={() => void act()} onClose={onClose} />;
}
