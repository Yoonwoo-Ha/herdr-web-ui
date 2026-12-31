import type { AppAlert, OvisApp } from "../../../packages/wire/desktop-app.ts";
import { bring, type Shows } from "./alone.ts";
import { leadsTo } from "./desktop.ts";
import type { News } from "./news.ts";
import type { Pcs } from "./pcs.ts";
import { alertsOff, settings } from "./settings.ts";

const byApp = (app: OvisApp): Shows => ({
  // whether a push could reach this browser, which an earlier page may have noted, says nothing here
  mine: () => !alertsOff(),
  isSeen: () => app.isSeen(),
  put: async (title, text, data) => { await app.alert({ tag: data.tag, title, text, open: leadsTo(data), silent: settings.sound } satisfies AppAlert); },
  close: async (tag) => { app.takeBack(tag); },
});
/** Has the desktop app show the alerts of this device: no push reaches a page in it. One of its pages alone does so. */
export const bringByApp = (news: News, pcs: Pcs, app: OvisApp): void => bring(news, pcs, byApp(app));
