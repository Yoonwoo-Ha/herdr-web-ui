/** What a phone from before Safari 17 lacks and this client uses. It is imported before all else. */
function at<T>(this: ArrayLike<T>, index: number): T | undefined { return this[index < 0 ? this.length + index : index]; }
for (const type of [Array, String]) if (!("at" in type.prototype)) Object.defineProperty(type.prototype, "at", { value: at, configurable: true, writable: true });
const lastIndex = function <T>(this: ArrayLike<T>, is: (item: T, index: number, all: ArrayLike<T>) => unknown): number { for (let i = this.length - 1; i >= 0; i--) if (is(this[i]!, i, this)) return i; return -1; };
const last = function <T>(this: ArrayLike<T>, is: (item: T, index: number, all: ArrayLike<T>) => unknown): T | undefined { return this[lastIndex.call(this, is as never)] as T | undefined; };
for (const [name, value] of [["findLastIndex", lastIndex], ["findLast", last]] as const) if (!(name in Array.prototype)) Object.defineProperty(Array.prototype, name, { value, configurable: true, writable: true });
// Mermaid needs both; what it copies is plain
(Object as { hasOwn?: typeof Object.hasOwn }).hasOwn ??= (of: object, name: PropertyKey) => Object.prototype.hasOwnProperty.call(of, name);
(globalThis as { structuredClone?: unknown }).structuredClone ??= (value: unknown): unknown => value === undefined ? value : JSON.parse(JSON.stringify(value));
(URL as { canParse?: typeof URL.canParse }).canParse ??= (url, base) => { try { return Boolean(new URL(url, base)); } catch { return false; } };

export {};
