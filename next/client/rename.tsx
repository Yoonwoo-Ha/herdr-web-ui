import { Dialog } from "@base-ui/react/dialog";
import { handy, useBack } from "./back.ts";
import { composes } from "./keys.ts";
import { t } from "./words.ts";

/** Asks for the new name of something that has no place of its own to write it in. `empty`: without one it goes by the name it has by itself. `most`: so many letters it takes. */
export function Rename({ title, label, save, name, empty = false, most = 200, onName, onClose }: { title: string; label: string; save: string; name: string; empty?: boolean; most?: number; onName: (name: string) => void; onClose: () => void }) {
  const button = "min-h-9 rounded-md px-4 text-sm font-medium touch:min-h-11";
  useBack(onClose, handy());
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop forceRender className="fixed inset-0 bg-scrim" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 w-96 max-w-[calc(100vw-2rem)] [transform:translate(-50%,-50%)] [--transform-origin:0_0] rounded-xl border border-hair-strong bg-raised p-5 shadow-menu outline-none max-wide:top-1/3">
          <form onSubmit={(event) => {
            event.preventDefault();
            const given = event.currentTarget.querySelector("input")!.value.trim();
            if (!given && !empty) return;
            onClose();
            if (given !== name) onName(given);
          }}>
            <Dialog.Title className="font-semibold text-strong">{title}</Dialog.Title>
            <label className="mt-3 block text-xs text-dim">{label}
              <input autoFocus defaultValue={name} maxLength={most} onFocus={({ target }) => target.select()} onKeyDown={(event) => { if (event.key === "Enter" && composes(event.nativeEvent)) event.preventDefault(); }} className="mt-1 h-10 w-full rounded-md border border-line-strong bg-input px-3 text-base text-text outline-none focus:border-accent touch:h-11 touch:text-field" />
            </label>
            <div className="mt-5 flex justify-end gap-2">
              <Dialog.Close className={`${button} hover:bg-hover`}>{t.cancel}</Dialog.Close>
              <button type="submit" className={`${button} bg-primary text-on-primary`}>{save}</button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
