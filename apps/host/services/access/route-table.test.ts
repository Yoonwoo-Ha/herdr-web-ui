import { expect, it } from "bun:test";
import { DRIVE_STARTS, LOCAL_STARTS, pathsOf, ROUTES, type RouteRow, routesWhere } from "./route-table.ts";

const ROWS = Object.entries<RouteRow>(ROUTES);

type Compiles<Row> = Row extends RouteRow ? true : false;
type Panel = { pc: "panel"; wait: "short"; local: false; watcher: "passes"; methods: readonly ["GET"]; person: false; control: false };

it("takes no row that leaves a field out", () => {
  // typecheck holds this: a row that began to compile would be `true` here, which `false` is not
  const without: {
    pc: Compiles<{ local: false; watcher: "passes" }>;
    local: Compiles<{ pc: null; watcher: "passes" }>;
    watcher: Compiles<{ pc: null; local: false }>;
    wait: Compiles<{ pc: "api"; local: false; watcher: "passes" }>;
    methods: Compiles<Omit<Panel, "methods">>;
    person: Compiles<Omit<Panel, "person">>;
    control: Compiles<Omit<Panel, "control">>;
  } = { pc: false, local: false, watcher: false, wait: false, methods: false, person: false, control: false };
  const whole: [Compiles<{ pc: null; local: false; watcher: "passes" }>, Compiles<Panel>] = [true, true];
  expect([...Object.values(without), ...whole]).toEqual([false, false, false, false, false, false, false, true, true]);
});

it("has no row a check would answer otherwise than the row says", () => {
  // a path is told by its start too, whatever its row says
  expect(ROWS.filter(([route, row]) => LOCAL_STARTS.test(route) && !row.local)).toEqual([]);
  expect(ROWS.filter(([route, row]) => DRIVE_STARTS.test(route) && row.watcher !== "refused" && row.watcher !== "refused-at-admission")).toEqual([]);
  // and by the row of any route whose parameter it fits: /api/devices/pair is also a /api/devices/:device_id
  const twice = ROWS.flatMap(([route, row]) => ROWS.filter(([other]) => other !== route && pathsOf(other).test(route)).map(([other, under]) => ({ route, row, other, under })));
  expect(twice.length).toBeGreaterThan(0);
  expect(twice.filter(({ row, under }) => !Bun.deepEquals(row, under))).toEqual([]);
});

it("matches whole paths alone, and nothing for rows there are none of", () => {
  const all = routesWhere(() => true);
  for (const path of ["session", "pane/prompt/answer", "devices/0123456789abcdef", "browser-panels/bp_01234567"]) expect([path, all.test(path)]).toEqual([path, true]);
  for (const path of ["", "sessio", "session/", "session/other", "/session", "SESSION", "constructor", "__proto__", "browser-panels/short"]) expect([path, all.test(path)]).toEqual([path, false]);
  const none = routesWhere(() => false);
  for (const path of ["", "session", "undefined"]) expect([path, none.test(path)]).toEqual([path, false]);
});
