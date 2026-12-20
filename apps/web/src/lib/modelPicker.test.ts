import { expect, test } from "bun:test";
import { favoriteKey, filterModels, pickerCatalog, readFavorites, toggleFavorite } from "./modelPicker.ts";
import { openPage } from "./page.fixture.ts";

const { rows, sources } = pickerCatalog([
  { id: "gpt-6-mini", label: "GPT-6 mini" },
  { id: "gpt-6", label: "GPT-6" },
  { id: "proxy/team/gpt-6", label: "GPT-6" },
  { id: "anthropic/claude-opus-5", label: "Claude Opus 5" },
  { id: "google/gemini-4", label: "Gemini 4" },
  { id: "gpt-6", label: "duplicate" },
  { id: "custom", label: "My model" },
]);
const favorites = new Set(["proxy/team/gpt-6", "not-in-the-list"]);

test("groups by route before maker and never invents a provider for a custom model", () => {
  expect(sources.map((row) => row.name)).toEqual(["OpenAI", "proxy", "Anthropic", "Google"]);
  expect(sources.find(({ name }) => name === "Google")?.mark).toBe("agy");
  expect(rows.at(-1)?.source).toBeNull();
  expect(filterModels(rows, sources[0]!, favorites, "").map((row) => row.id)).toEqual(["gpt-6-mini", "gpt-6"]);
  expect(filterModels(rows, "favorites", favorites, "  ").map((row) => row.id)).toEqual(["proxy/team/gpt-6"]);
  expect(filterModels(rows, "all", favorites, "")).toHaveLength(6);
});

test("a search reaches outside the selected source, including vendor names, and ranks exact IDs first", () => {
  const hits = filterModels(rows, "favorites", favorites, "  GPT-6  ");
  expect(hits.map((row) => row.id)).toEqual(["gpt-6", "gpt-6-mini", "proxy/team/gpt-6"]);
  expect(filterModels(rows, sources[0]!, favorites, "AnThRoPiC  opus").map((row) => row.id)).toEqual(["anthropic/claude-opus-5"]);
  expect(filterModels(rows, "all", favorites, "proxy  team/")[0]?.detail).toBe("proxy/team/gpt-6");
  expect(rows[0]?.id).toBe("gpt-6-mini");
});

test("a pasted case-sensitive ID wins even when the provider lists another spelling first", () => {
  const { rows } = pickerCatalog([{ id: "team/work", label: "Work" }, { id: "team/Work", label: "Work" }]);
  expect(filterModels(rows, "all", favorites, " team/Work ")[0]?.id).toBe("team/Work");
});

test("favorites are per hosted server, PC and harness, and never replace the caller's set", async () => {
  const page = openPage("http://localhost/s/0123456789abcdef0123456789abcdef/");
  try {
    const key = favoriteKey("local", "pi");
    const empty = readFavorites(key);
    const selected = toggleFavorite(key, empty, "proxy/team/gpt-6");
    expect([...empty]).toEqual([]);
    expect([...readFavorites(key)]).toEqual(["proxy/team/gpt-6"]);
    expect(readFavorites(favoriteKey("other", "pi")).size).toBe(0);
    expect(readFavorites(favoriteKey("local", "omo")).size).toBe(0);
    window.history.replaceState(null, "", "/s/fedcba9876543210fedcba9876543210/");
    expect(readFavorites(favoriteKey("local", "pi")).size).toBe(0);
    expect(toggleFavorite(key, selected, "proxy/team/gpt-6").size).toBe(0);
    expect(window.localStorage.getItem(key)).toBeNull();
  } finally {
    await page.close();
  }
});

test("bad or blocked local storage does not prevent using the picker", async () => {
  const page = openPage();
  try {
    const key = favoriteKey("local", "codex");
    window.localStorage.setItem(key, "invalid");
    expect(readFavorites(key).size).toBe(0);
    window.localStorage.setItem(key, JSON.stringify(["gpt-6", 3, null, "", "gpt-6"]));
    expect([...readFavorites(key)]).toEqual(["gpt-6"]);
    Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new Error("blocked"); } });
    expect([...toggleFavorite(key, readFavorites(key), "gpt-6-mini")]).toEqual(["gpt-6-mini"]);
  } finally {
    await page.close();
  }
});
