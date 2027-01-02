/** What is told of a page that stands beside a pane (browser-control.ts), to whoever shows it there. */
import type { PageAct } from "../../../../packages/wire/v1.ts";
import type { ControlFrame } from "../../../../packages/protocol/browser-control.ts";
import type { ControlledPage, PageWindow } from "./controlled-page.ts";
import type { OwnChromes } from "./own-chromes.ts";

/** Whether a picture is `drawnOf` a document that is not the one in `front` any more. */
export const isPast = (drawnOf: string | undefined, front: PageWindow | undefined): boolean => drawnOf !== undefined && front !== undefined && drawnOf !== front.document();

/** What an agent waits for in a page that it handed over: its own words, and since when. */
export interface Asked { readonly at: number; readonly reason: string }

export interface PageBeside {
  readonly id: string;
  /** null while it is being opened */
  readonly page: ControlledPage | null;
  readonly frame: ControlFrame | null;
  /** the address of what `frame` shows, as it was drawn, which target that is, and which document of it */
  readonly drawnAt?: string | undefined;
  readonly drawnIn?: string | undefined;
  readonly drawnOf?: string | undefined;
  /** the page has gone on since that was drawn */
  readonly past: boolean;
  /** by a person, who uses it or has it until they give it back; `held`: by one at all, today's short hold included */
  readonly taken: boolean;
  readonly held: boolean;
  /** no agent is at work there: a mouse that only goes over it disturbs nobody */
  readonly free: boolean;
  /** its agent waits until they have left it alone */
  readonly waits: boolean;
  /** an agent has its key */
  readonly driven: boolean;
  /** none has, and the one in the pane would not go on in it */
  readonly other: boolean;
  /** why that agent handed it over */
  readonly reason?: string | undefined;
  readonly acts: readonly PageAct[];
  /** the person's own Chrome that it is in */
  readonly own?: ReturnType<OwnChromes["of"]>;
}
