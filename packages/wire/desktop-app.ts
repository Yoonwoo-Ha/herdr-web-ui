/**
 * What the desktop app does for a page of Ovis that it shows, this PC's own or that of app.ovis.sh. Its preload hands it to
 * the page as `ovisApp` (apps/desktop/src/preload.ts). Page and app are updated apart, so either may be the older one.
 */
export interface OvisApp {
  /** The app's own version. */
  readonly version: string;
  /** The app's window with the screens of Ovis, one that a page opened beside it, or the small one under its sign in the tray, which is there from its start and brings the alerts. */
  readonly window: "main" | "beside" | "tray";
  /** An alert of the system, in the place of the one with its tag. False where the system shows none. */
  alert(alert: AppAlert): Promise<boolean>;
  takeBack(tag: string): void;
  /** Whether somebody sits at one of the app's windows. */
  isSeen(): Promise<boolean>;
  /** It is drawn, and so many agents wait for somebody: the app says that number from now on. For the small window, and for the large one where that has no small one beside it. */
  tell(waiting: number): void;
  /** Shows the app's window, at `open` where that is given: an address of these screens. */
  show(open?: string): void;
  /** Hears where an alert, the tray or a link leads, also of one from before it listened. */
  onOpen(listener: (open: string) => void): void;
  /** Signs in by the browser of the system: a provider may refuse a page inside an app. */
  readonly signIn: {
    /** The address on this PC to come back to. */
    returns(): Promise<string>;
    /** Opens `page` there, and gives what it came back with. */
    open(page: string): Promise<string>;
    end(): void;
  };
  /** For the small window alone. */
  readonly tray?: {
    /** So high is what it shows. */
    fits(height: number): void;
    hide(): void;
    quit(): void;
    /** The newer version that the app has ready, or null, now and whenever that changes. */
    onUpdate(listener: (version: string | null) => void): void;
    /** Starts the app anew with it. */
    update(): void;
  };
}

export interface AppAlert {
  readonly tag: string;
  readonly title: string;
  readonly text: string;
  /** Where a press on it leads. */
  readonly open: string;
  /** The page sounds for it by itself. */
  readonly silent: boolean;
}

/** The app says what it is in its user agent too, by which a PC names the device. */
export const APP_AGENT = "OvisApp";
