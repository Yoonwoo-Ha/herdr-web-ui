/** What the window behind this extension's button and its worker say to each other. */
import type { Offer } from "../../packages/browser/bridge.ts";
import type { Known, Ovis } from "./ovis.ts";

/** An Ovis as it is shown there. `pages`: so many of its agents' are open here. */
export interface Shown extends Omit<Known, "relay"> { readonly is: Ovis["is"]; readonly why?: Ovis["why"]; readonly isFar?: true; readonly pages: number }
/** Why one that is offered was not connected: it answers from the internet (`public`), not at all (`silent`), or has said no. */
export type Failed = "public" | "silent" | NonNullable<Ovis["why"]>;
export type FromWorker = { readonly ovises: readonly Shown[] } | { readonly connected: Failed | null };
/** Connects the Ovis of that offer, which stood in an address there; closes all that is open for one; or disconnects it. */
export type FromWindow = { readonly do: "connect"; readonly offer: Offer; readonly at: string; readonly as: string } | { readonly do: "stop" | "leave"; readonly key: string };
