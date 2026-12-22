/** tla-ts cannot run the host's TextEncoder. This one writes the ASCII a model sends: import it before the code under test. */
globalThis.TextEncoder = class {
  encodeInto(text: string, into: Uint8Array): void { for (let at = 0; at < text.length; at++) into[at] = text.charCodeAt(at); }
} as unknown as typeof TextEncoder;
