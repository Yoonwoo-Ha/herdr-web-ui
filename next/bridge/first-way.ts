import type { Way } from "../client/way.ts";
import { joins, signedInAs } from "./joins.ts";

/** What the screens have before any PC is known (first.ts): the account, which a PC with no screen may ask to be added to. */
Object.assign(globalThis, { ovisWay: (near: Way): Way => ({ ...near, served: false, joins, signedInAs }) });
