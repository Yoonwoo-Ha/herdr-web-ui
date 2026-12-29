/** `text` as a quote, every line of it. */
export const quoted = (text: string): string => text.replace(/\r\n?/g, "\n").replace(/^\s*\n/, "").trimEnd().split("\n").map((line) => line.trim() ? `> ${line}` : ">").join("\n");
