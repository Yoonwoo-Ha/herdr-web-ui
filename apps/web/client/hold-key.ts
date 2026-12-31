import { settings } from "./settings.ts";

/** The key that holds a message in the chat until somebody sends it from there. No other takes its place: it can only be turned off, which is kept by the name that today's Ovis has for it. */
export const HOLD = { name: "hold-message", chord: "alt+Enter" } as const;
export const isHold = ({ key, altKey, shiftKey, ctrlKey, metaKey }: Pick<KeyboardEvent, "key" | "altKey" | "shiftKey" | "ctrlKey" | "metaKey">): boolean => key === "Enter" && altKey && !shiftKey && !ctrlKey && !metaKey && settings.keys[HOLD.name] !== null;
