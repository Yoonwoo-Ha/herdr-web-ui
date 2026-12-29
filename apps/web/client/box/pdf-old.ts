import "../old.ts";

/** What pdf.js needs and an iPhone from before iOS 17.4 lacks. Its worker has none of what the page has, and imports this too. */
(Promise as { withResolvers?: unknown }).withResolvers ??= function withResolvers<T>(this: PromiseConstructor) {
  let resolve!: (value: T | PromiseLike<T>) => void, reject!: (why?: unknown) => void;
  const promise = new this<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
