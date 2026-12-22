/** tla-ts cannot run the host's TextDecoder. This one reads the ASCII a model sends: import it before the code under test. */
globalThis.TextDecoder = class {
  decode(bytes?: Uint8Array): string { return bytes ? String.fromCharCode(...bytes) : ""; }
} as unknown as typeof TextDecoder;
