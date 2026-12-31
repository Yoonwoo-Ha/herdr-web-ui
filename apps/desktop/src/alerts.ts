import { nativeImage, Notification } from "electron";
import type { AppAlert } from "../../../packages/wire/desktop-app.ts";

/** So long after an alert was handed to the system one that says nothing of it counts as shown. */
const SAYS_MS = 2_000;

/** The alerts that stand in the system, by their tags: held here, as the press on one that nothing holds never arrives. */
export class Alerts {
  readonly #up = new Map<string, Notification>();
  /** `icon`: for Linux, which draws one of its own only for an app that was installed as a package. */
  constructor(private readonly icon: string, private readonly opens: (address: string) => void) {}

  /** False where the system shows none, or says that this one could not be. */
  show({ tag, title, text, open, silent }: AppAlert): Promise<boolean> {
    if (!Notification.isSupported()) return Promise.resolve(false);
    this.takeBack(tag);
    const one = new Notification({ title, body: text, silent, ...process.platform === "linux" && { icon: nativeImage.createFromPath(this.icon).resize({ width: 128 }) } });
    this.#up.set(tag, one);
    const gone = (): void => { if (this.#up.get(tag) === one) this.#up.delete(tag); };
    one.once("click", () => { gone(); this.opens(open); });
    one.once("close", gone);
    return new Promise((done) => {
      one.once("show", () => done(true));
      one.once("failed", (_event, error) => { gone(); console.error(`An alert was not shown: ${error}`); done(false); });
      setTimeout(() => done(true), SAYS_MS);
      one.show();
    });
  }
  takeBack(tag: string): void { const one = this.#up.get(tag); this.#up.delete(tag); one?.close(); }
}

/** An alert as a page has written it, or null. */
export function alertOf(value: unknown): AppAlert | null {
  const { tag, title, text, open, silent } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  return typeof tag === "string" && typeof title === "string" && typeof text === "string" && typeof open === "string" && typeof silent === "boolean" ? { tag: tag.slice(0, 500), title: title.slice(0, 200), text: text.slice(0, 1_000), open, silent } : null;
}
