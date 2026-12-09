export const OVIS_ACCOUNT_OPENS_ALL = "OVIS_ACCOUNT_OPENS_ALL";

/** Also read by the dependency-free launcher before it adopts a legacy state directory. */
/** `value`: the OVIS_ACCOUNT_OPENS_ALL environment variable. */
export function accountOpensAll(value: string | undefined): boolean {
  return value !== "0";
}
