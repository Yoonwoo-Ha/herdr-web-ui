import { Component, type ReactNode } from "react";
import type { BrokenProps } from "./broken.tsx";
import { later } from "./later.ts";
import { use } from "./used.ts";
import { t } from "./words.ts";

/** What stands in the place of a part that broke; main.tsx fetches it after the first picture. */
export const useBroken = later(() => import("./broken.tsx"), "first");
export function Broke(given: BrokenProps) {
  const part = useBroken(), failed = useBroken.useFailed();
  return part ? <part.Broken {...given} /> : failed && <button data-broke type="button" {...use("trouble_again")} className="m-auto p-3 text-accent" onClick={() => location.reload()}>{t.tryAgain}</button>;
}

interface Props {
  children: ReactNode;
  /** Once this is another one it is drawn anew. */
  of?: unknown;
  /** The place, where the usual words need more around them there. */
  as?: BrokenProps["as"];
  /** What stands there instead of the usual words. `again` draws it anew. */
  instead?: (again: () => void, error: unknown) => ReactNode;
}
interface State { broke: { error: unknown } | null; of: unknown }

/** Holds a mistake in drawing to its place: without this around it React takes the whole page away. The console of the browser has the mistake. */
export class Held extends Component<Props, State> {
  override state: State = { broke: null, of: this.props.of };
  static getDerivedStateFromProps({ of }: Props, state: State): State | null { return of === state.of ? null : { broke: null, of }; }
  static getDerivedStateFromError(error: unknown): Pick<State, "broke"> { return { broke: { error } }; }
  #again = (): void => this.setState({ broke: null });
  override render(): ReactNode {
    const { broke } = this.state, { children, as, instead } = this.props;
    return !broke ? children : instead ? instead(this.#again, broke.error) : <Broke as={as} again={this.#again} error={broke.error} />;
  }
}
