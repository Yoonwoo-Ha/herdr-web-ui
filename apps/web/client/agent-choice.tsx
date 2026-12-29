import { Select } from "@base-ui/react/select";
import { Check, ChevronDown, Plus } from "lucide-react";
import { useState } from "react";
import type { Agents } from "../../../packages/wire/v1.ts";
import { handy, useBack } from "./back.ts";
import { Mark } from "./parts.tsx";

/** No agent has this id. */
const ADD = "+";
/** Who is to work there, as one field that opens a list; a list of the browser's own holds no marks. */
export function AgentChoice({ label, plain, waits, agents, value, className, add, onChange }: { /** Where one that is not there yet comes from. */ add: { label: string; go: () => void }; label: string; /** What a terminal without an agent is called. */ plain: string; /** Stands there until it is known which there are. */ waits: string; agents: Agents["agents"] | null; value: string | null; className: string; onChange: (agent: string) => void }) {
  const [open, setOpen] = useState(false), all = [{ id: "", name: plain }, ...agents ?? []], chosen = all.find(({ id }) => id === value);
  const mark = ({ id, name }: { id: string; name: string }) => <Mark agent={id ? { id, name } : null} size={16} tint={id ? "text-text" : "text-dim"} />;
  useBack(() => setOpen(false), open && handy());
  return (
    <Select.Root value={value} items={all.map(({ id, name }) => ({ value: id, label: name }))} open={open} onOpenChange={setOpen} onValueChange={(next) => { if (next === ADD) add.go(); else if (next !== null) onChange(next); }}>
      {/* its words are drawn anew as the agents come: a press on them in that moment is one on the button all the same */}
      <Select.Trigger data-first aria-label={label} className={`${className} flex items-center gap-2 text-left *:pointer-events-none`}>
        {chosen ? <>{mark(chosen)}<span className="min-w-0 flex-1 truncate">{chosen.name}</span></> : <span className="min-w-0 flex-1 truncate text-dim">{waits}</span>}
        <Select.Icon className="flex-none text-dim"><ChevronDown size={16} aria-hidden="true" /></Select.Icon>
      </Select.Trigger>
      <Select.Portal><Select.Positioner sideOffset={4} alignItemWithTrigger={false} className="z-50"><Select.Popup className="max-h-[min(20rem,var(--available-height))] w-(--anchor-width) overflow-y-auto overscroll-contain rounded-lg border border-hair-strong bg-pop p-1 shadow-menu outline-none"><Select.List>
        {all.map((one) => <Select.Item key={one.id} value={one.id} className="flex min-h-8.5 cursor-pointer items-center gap-2 rounded-sm px-2 text-sm outline-none data-highlighted:bg-hover data-selected:font-medium data-selected:text-strong touch:min-h-11 touch:text-base">{mark(one)}<Select.ItemText className="min-w-0 flex-1 truncate">{one.name}</Select.ItemText><Select.ItemIndicator><Check size={14} className="text-accent" aria-hidden="true" /></Select.ItemIndicator></Select.Item>)}
        <Select.Separator className="mx-2 my-1 h-px bg-line" />
        <Select.Item value={ADD} className="flex min-h-8.5 cursor-pointer items-center gap-2 rounded-sm px-2 text-sm outline-none data-highlighted:bg-hover touch:min-h-11 touch:text-base"><Plus size={16} className="flex-none text-dim" /><Select.ItemText className="min-w-0 flex-1 truncate">{add.label}</Select.ItemText></Select.Item>
      </Select.List></Select.Popup></Select.Positioner></Select.Portal>
    </Select.Root>
  );
}
