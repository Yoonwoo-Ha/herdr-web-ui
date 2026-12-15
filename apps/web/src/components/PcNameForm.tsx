import "./AccountPcs.css";

import { useId, useState, type FormEvent } from "react";

import { useT } from "../lib/i18n.ts";

/** Names this PC when another PC of the account has its name (PcNameTaken): a name of its own, never the one taken. */
export function PcNameForm({ taken, onName, onCancel }: { readonly taken: string; readonly onName: (name: string) => void; readonly onCancel: () => void }) {
  const t = useT();
  const id = useId();
  const [name, setName] = useState(taken);
  const chosen = name.trim();
  // compared as the account's other names are (addThisPc.ts labelTaken); another PC of the name is told by the service's list
  const usable = chosen !== "" && chosen.toLowerCase() !== taken.trim().toLowerCase();
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (usable) onName(chosen);
  };
  return (
    <form className="account-pc-name flex flex-col gap-2" onSubmit={submit}>
      <label className="settings-description" htmlFor={id}>{t("Another PC in your account is already called {name}. Give this PC a name of its own.", { name: taken })}</label>
      <input id={id} className="input" value={name} maxLength={48} autoComplete="off" spellCheck={false} onChange={(event) => setName(event.target.value)} />
      <div className="account-device-actions flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={!usable}>{t("Add this PC to my account")}</button>
        <button type="button" className="btn" onClick={onCancel}>{t("Cancel")}</button>
      </div>
    </form>
  );
}
