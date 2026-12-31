import { ArrowDownAZ, ArrowDownZA, Clock, ClockArrowDown, ClockArrowUp, Hourglass, Layers } from "lucide-react";
import type { Order } from "../agent-order.ts";
import type { Choice } from "../more.tsx";
import { language, t } from "../words.ts";

const en = { within: "Within a state", withins: { recent: "Recent", wait: "Longest wait", name: "Name" }, ways: { name: ["A to Z", "Z to A"], activity: ["Newest first", "Oldest first"] } satisfies Record<string, [string, string]> };
const ja: typeof en = { within: "同じ状態の中で", withins: { recent: "新しい順", wait: "待ち時間順", name: "名前順" }, ways: { name: ["昇順", "降順"], activity: ["新しい順", "古い順"] } };
const zh: typeof en = { within: "同一状态内", withins: { recent: "按最近变化", wait: "按等待时长", name: "按名称" }, ways: { name: ["A 到 Z", "Z 到 A"], activity: ["最新在前", "最早在前"] } };
const ko: typeof en = { within: "같은 상태 안에서", withins: { recent: "최근", wait: "오래 기다린 순", name: "이름" }, ways: { name: ["가나다순", "가나다 역순"], activity: ["최근 변경 먼저", "오래된 변경 먼저"] } };
const words = language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en;

/** The sign of each order of the agents. */
export const ICONS = { state: Clock, workspace: Layers, waiting: Hourglass, activity: ClockArrowDown, name: ArrowDownAZ };
const WITHIN = { recent: ClockArrowDown, wait: Hourglass, name: ArrowDownAZ }, TURNED = { activity: [ClockArrowDown, ClockArrowUp], name: [ArrowDownAZ, ArrowDownZA] } as const;

/** What their menu has to choose from: the orders, and what there is to say more of the one that holds. */
export function choicesOf({ by, within, reverse }: Order, arrange: (change: Partial<Order>) => void): Choice[] {
  const orders = (["waiting", "workspace", "activity", "name", "state"] as const).map((one): Choice => ({ icon: ICONS[one], label: t.orders[one], uses: `sort_${one}`, on: one === by, act: () => arrange({ by: one }), ...one === "waiting" ? { part: t.sortAgents } : {} }));
  const more = by === "state" ? (["recent", "wait", "name"] as const).map((one, index): Choice => ({ icon: WITHIN[one], label: words.withins[one], uses: "sort_within", on: one === within, act: () => arrange({ within: one }), ...index === 0 ? { part: words.within } : {} }))
    : by === "activity" || by === "name" ? ([0, 1] as const).map((back): Choice => ({ icon: TURNED[by][back], label: words.ways[by][back]!, uses: "sort_reverse", on: (back === 1) === reverse, act: () => arrange({ reverse: back === 1 }), ...back ? {} : { part: "" } })) : [];
  return [...orders, ...more];
}
