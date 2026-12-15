import type { AccountProvider } from "../../../../../packages/account/store.ts";

export const PROVIDER_NAMES: Record<AccountProvider, string> = { github: "GitHub", google: "Google", apple: "Apple" };

/** The providers a sign-in page offers, as one choice in `locale` ("Google or Apple"). */
export function providerChoice(locale: string, providers: readonly AccountProvider[]): string {
  return new Intl.ListFormat(locale, { type: "disjunction" }).format(providers.map((provider) => PROVIDER_NAMES[provider]));
}
