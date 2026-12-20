import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Network, SquareTerminal, X } from "lucide-react";
import type { CLIProxyStatus, UsageProviderId } from "../../../../packages/protocol/protocol.ts";
import type { UsageLoginProvider } from "../../../../packages/protocol/usage-login.ts";
import { fetchUsageLoginProviders } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { PROVIDER_MARK, PROVIDER_NAME } from "../lib/usage.ts";
import { AgentMark } from "./AgentMark.tsx";
import { CLIProxyAccountLogin } from "./CLIProxyLogin.tsx";
import { Button } from "./ui/Button.tsx";
import { UiDialog, UiDialogBody, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";
import { UiFrame } from "./ui/Frame.tsx";
import { UsageHubConnect } from "./UsageHubConnect.tsx";
import { UsageLocalLogin } from "./UsageLocalLogin.tsx";

const ACCOUNT_CHOICE_CLASS =
  "account-choice flex items-center gap-3 w-full min-h-[var(--touch-target)] p-4 text-start bg-elevated border [border-width:var(--hairline)] border-border-hairline [box-shadow:var(--control-shadow)] rounded-md text-text-strong cursor-pointer transition-[background-color,border-color] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none hover-fine:hover:enabled:bg-hover hover-fine:hover:enabled:border-border disabled:bg-transparent disabled:border-transparent disabled:shadow-none disabled:text-text-dim disabled:cursor-default [&>svg]:shrink-0 [&>.agent-mark]:shrink-0 [&>span]:flex [&>span]:flex-col [&>span]:gap-1 [&>span]:min-w-0";

type Step = { readonly kind: "provider" } | { readonly kind: "hub"; readonly returnTo: UsageLoginProvider | null }
  | { readonly kind: "account"; readonly provider: UsageLoginProvider; readonly method: "choose" | "local" | "hub" };

export function UsageAccountDialog({ editHub, provider: preset = null, hub, onHubChanged, onAccountsChanged, onLocalLogin, onClose }: {
  readonly editHub: boolean;
  readonly provider?: UsageProviderId | null;
  readonly hub: CLIProxyStatus | null;
  readonly onHubChanged: (status: CLIProxyStatus) => void;
  readonly onAccountsChanged: () => void;
  readonly onLocalLogin: (paneId: string) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [step, setStep] = useState<Step>(editHub ? { kind: "hub", returnTo: null } : { kind: "provider" });
  const [providers, setProviders] = useState<readonly UsageLoginProvider[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetchUsageLoginProviders(controller.signal).then((result) => {
      setProviders(result.providers);
      const named = result.providers.find((candidate) => candidate.id === preset);
      if (named !== undefined && !editHub) setStep((current) => current.kind === "provider" ? { kind: "account", provider: named, method: "choose" } : current);
    })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : t("Could not load sign-in options")); });
    return () => controller.abort();
  }, [t, preset, editHub]);
  const surface = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const lastStep = useRef<Step | null>(null);
  const loadedProviders = useRef(false);
  const nextFocusTarget = (): HTMLElement | null =>
    content.current?.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled)") ?? surface.current;
  useLayoutEffect(() => {
    const stepChanged = lastStep.current !== step;
    lastStep.current = step;
    const providersArrived = step.kind === "provider" && providers !== null && !loadedProviders.current;
    if (providers !== null) loadedProviders.current = true;
    const active = document.activeElement;
    const hasValidContentFocus =
      active instanceof HTMLElement &&
      content.current?.contains(active) === true &&
      !active.hasAttribute("disabled");
    if (!stepChanged && !providersArrived && hasValidContentFocus) return;
    nextFocusTarget()?.focus();
  }, [step, providers, error]);
  const done = () => { onAccountsChanged(); onClose(); };
  let title: string;
  let body: ReactNode;
  let current: number;
  let steps = [t("Provider"), t("Method"), t("Sign in")];
  let back = () => setStep({ kind: "provider" });
  switch (step.kind) {
    case "provider":
      title = t("Choose a provider"); current = 0;
      body = <div className="account-choices account-provider-grid grid grid-cols-2 [@media(max-width:640px)]:grid-cols-1 gap-2 min-w-0">
        {error && <p className="settings-hint account-error text-status-blocked" role="alert">{error}</p>}
        {!providers && !error && <p className="settings-hint" role="status">{t("Loading…")}</p>}
        {providers?.map((provider) => <button key={provider.id} type="button" className={ACCOUNT_CHOICE_CLASS} aria-label={PROVIDER_NAME[provider.id]} aria-describedby={`usage-provider-desc-${provider.id}`} onClick={() => setStep({ kind: "account", provider, method: "choose" })}>
          <AgentMark agent={PROVIDER_MARK[provider.id]} size={24} /><span><strong>{PROVIDER_NAME[provider.id]}</strong><span id={`usage-provider-desc-${provider.id}`} className="settings-hint">{provider.id === "claude" || provider.id === "codex" ? t("On this PC or through the hub") : t("On the server PC")}</span></span>
        </button>)}
        <button type="button" className={ACCOUNT_CHOICE_CLASS} aria-label={t("Hub")} onClick={() => setStep({ kind: "hub", returnTo: null })}><Network size={24} aria-hidden="true" /><span><strong>{t("Hub")}</strong><span className="settings-hint">{t("Import accounts from CLIProxyAPI")}</span></span></button>
      </div>;
      break;
    case "hub":
      title = t("Connect a hub"); current = 1; steps = [t("Provider"), t("Connection")];
      body = <UsageHubConnect hub={hub} onConnected={onHubChanged} onDone={() => {
        onAccountsChanged();
        if (step.returnTo) setStep({ kind: "account", provider: step.returnTo, method: "choose" });
        else onClose();
      }} />;
      if (step.returnTo) back = () => { if (step.returnTo) setStep({ kind: "account", provider: step.returnTo, method: "choose" }); };
      break;
    case "account": {
      const hubProvider = step.provider.id === "claude" || step.provider.id === "codex" ? step.provider.id : null;
      let local: ReactNode = null;
      let showHub = hubProvider !== null;
      let active = false;
      switch (step.method) {
        case "choose":
          title = t("How do you want to sign in?"); current = 1;
          local = !step.provider.installed
            ? <p className="settings-hint">{t("Install {cli} on the server PC first.", { cli: step.provider.cli })}</p>
            : step.provider.local
              ? <button type="button" className={ACCOUNT_CHOICE_CLASS} onClick={() => setStep({ ...step, method: "local" })}><SquareTerminal size={24} aria-hidden="true" /><span><strong>{t("On this PC")}</strong><span className="settings-hint">{t("Official CLI in a new tab")}</span></span></button>
              : <p className="settings-hint">{t("Sign in from the Antigravity app on the server PC.")}</p>;
          break;
        case "local":
          title = t("Sign in to {provider}", { provider: PROVIDER_NAME[step.provider.id] }); current = 2;
          local = <UsageLocalLogin provider={step.provider} onStarted={onLocalLogin} onFollowed={done} />; showHub = false;
          back = () => setStep({ ...step, method: "choose" });
          break;
        case "hub":
          title = t("Sign in to {provider}", { provider: PROVIDER_NAME[step.provider.id] }); current = 2; active = true;
          back = () => setStep({ ...step, method: "choose" });
          break;
        default: { const unexpected: never = step.method; throw new Error(String(unexpected)); }
      }
      body = <div className="account-choices flex flex-col gap-2 min-w-0">
        {local}
        {showHub && hubProvider !== null && (hub?.ok
          ? <CLIProxyAccountLogin provider={hubProvider} active={active} onStarted={() => setStep({ ...step, method: "hub" })} onAccountsChanged={done} />
          : <UiFrame className="gap-1">
              <button type="button" className={ACCOUNT_CHOICE_CLASS} disabled><Network size={24} aria-hidden="true" /><span><strong>{t("Through the hub")}</strong></span></button>
              <Button variant="ghost" className="w-full justify-center" onClick={() => setStep({ kind: "hub", returnTo: step.provider })}>{t("Connect a hub first")}</Button>
            </UiFrame>)}
      </div>;
      break;
    }
    default: { const unexpected: never = step; throw new Error(String(unexpected)); }
  }
  return (
    <UiDialog
      open
      onClose={onClose}
      surfaceRef={surface}
      initialFocus={nextFocusTarget}
      tabIndex={-1}
      className="usage-account-dialog"
      aria-labelledby="usage-account-title"
    >
      <UiDialogHeader>
        {current > 0 && <button className="icon-button" type="button" aria-label={t("Back")} onClick={back}><ArrowLeft size={18} aria-hidden="true" /></button>}
        <UiDialogTitle id="usage-account-title">{title}</UiDialogTitle>
        <button className="icon-button" type="button" aria-label={t("Close")} onClick={onClose}><X size={18} aria-hidden="true" /></button>
      </UiDialogHeader>
      <UiDialogBody className="flex flex-col gap-4 min-w-0">
        <ol className="account-steps flex items-center gap-3 p-0 m-0 list-none text-text-dim text-meta [&_li+li]:before:content-['/'] [&_li+li]:before:me-3 [&_[aria-current=step]]:text-text-strong [&_[aria-current=step]]:font-medium" aria-label={t("Account setup")}>{steps.map((label, index) => <li key={label} aria-current={index === current ? "step" : undefined}>{label}</li>)}</ol>
        <div ref={content} className="account-step-content flex flex-col gap-4 min-w-0">{body}</div>
      </UiDialogBody>
    </UiDialog>
  );
}
