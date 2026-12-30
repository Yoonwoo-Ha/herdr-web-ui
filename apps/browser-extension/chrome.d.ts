/** All that this extension asks of Chrome, and no more: what is not here it does not use. */
declare namespace chrome {
  export interface ChromeEvent<Listener extends (...args: never[]) => void> { addListener(listener: Listener): void; removeListener(listener: Listener): void }

  /** Of a tab Chrome says neither its address nor its title here: that would take a permission of its own. Only of the one in front it does, where its person has just pressed the button of this extension. */
  export namespace tabs {
    interface Tab { readonly id?: number; readonly windowId: number; readonly groupId: number; readonly active: boolean; readonly openerTabId?: number; readonly url?: string; /** when its person has looked at it last: since Chrome 121 */ readonly lastAccessed?: number }
    function create(what: { windowId: number; url: string; active: boolean }): Promise<Tab>;
    function discard(id: number): Promise<Tab | undefined>;
    /** Another tab beside that one, which has all of it: where it is, how it came there, and what was typed. */
    function duplicate(id: number): Promise<Tab | undefined>;
    function get(id: number): Promise<Tab>;
    function group(what: { tabIds: [number]; groupId: number } | { tabIds: [number]; createProperties: { windowId: number } }): Promise<number>;
    function move(id: number, where: { windowId: number; index: -1 }): Promise<unknown>;
    function query(which: { groupId?: number } | { active: true; currentWindow: true }): Promise<Tab[]>;
    function remove(id: number): Promise<void>;
    function ungroup(id: number): Promise<void>;
    function update(id: number, what: { active: true }): Promise<unknown>;
    const onCreated: ChromeEvent<(tab: Tab) => void>;
    const onRemoved: ChromeEvent<(id: number) => void>;
    const onUpdated: ChromeEvent<(id: number, change: { readonly groupId?: number; readonly status?: string }) => void>;
  }
  export namespace tabGroups { function update(id: number, what: { title: string; color: "blue" }): Promise<unknown> }
  export namespace windows { function create(what: { url: string; focused: boolean }): Promise<{ readonly id?: number; readonly tabs?: tabs.Tab[] } | undefined> }

  /** `debugger` is no name that a namespace may have */
  namespace debugging {
    interface Debuggee { readonly tabId?: number }
    interface DebuggerSession extends Debuggee { readonly sessionId?: string }
    function attach(whom: Debuggee, version: string): Promise<void>;
    function detach(whom: Debuggee): Promise<void>;
    /** What stands open in this Chrome. It says of a tab here what it does not say of it above. */
    function getTargets(): Promise<{ readonly id: string; readonly type: string; readonly tabId?: number; readonly title: string; readonly url: string }[]>;
    function sendCommand(whom: DebuggerSession, method: string, params?: Record<string, unknown>): Promise<Record<string, unknown> | undefined>;
    const onEvent: ChromeEvent<(source: DebuggerSession, method: string, params?: Record<string, unknown>) => void>;
    const onDetach: ChromeEvent<(source: Debuggee, reason: string) => void>;
  }
  export { debugging as debugger };

  /** `local` stands on the disk, and `session` for as long as this Chrome is open. */
  export namespace storage {
    interface Area { get(name: string): Promise<Record<string, unknown>>; set(what: Record<string, unknown>): Promise<void> }
    const local: Area;
    const session: Area;
  }
  export namespace alarms {
    function create(name: string, when: { periodInMinutes: number }): Promise<void>;
    function clear(name: string): Promise<boolean>;
    const onAlarm: ChromeEvent<() => void>;
  }
  /** A document that nobody sees. There is one at most, and Chrome wants to know what for, by a list of its own. */
  export namespace offscreen {
    function createDocument(what: { url: string; reasons: ["WORKERS"]; justification: string }): Promise<void>;
    function closeDocument(): Promise<void>;
  }
  export namespace action {
    function setBadgeText(what: { text: string }): Promise<void>;
    function setBadgeBackgroundColor(what: { color: string }): Promise<void>;
  }
  export namespace i18n {
    function getMessage(name: string, given?: string[]): string;
    function getUILanguage(): string;
  }
  export namespace runtime {
    interface Port { postMessage(what: unknown): void; disconnect(): void; readonly onMessage: ChromeEvent<(what: unknown) => void>; readonly onDisconnect: ChromeEvent<() => void> }
    function connect(): Port;
    function getManifest(): { readonly version: string };
    function getPlatformInfo(): Promise<{ readonly os: string }>;
    function reload(): void;
    const onConnect: ChromeEvent<(port: Port) => void>;
    const onInstalled: ChromeEvent<() => void>;
    const onStartup: ChromeEvent<() => void>;
    const onUpdateAvailable: ChromeEvent<() => void>;
  }
}
