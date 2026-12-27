/** Where a long Markdown file is read (reading.ts): one that takes long, or never ends, holds up nothing else there. */
import { tokensOf } from "../chat/lexer.ts";

addEventListener("message", ({ data }: MessageEvent<string>) => { postMessage(tokensOf(data)); });
// from now on its time counts, and not while it was on its way
postMessage(null);
