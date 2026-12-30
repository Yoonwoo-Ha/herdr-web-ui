/** What Chrome's store has on its button in any browser. */
const BUTTON = /(Add to Chrome|Chrome에 추가|Chrome に追加|添加至 Chrome)/;
/** The particles of Korean behind a name that ends in no consonant as it is said, as all of these do but Chrome. No other language has them. */
const OPEN: Readonly<Record<string, string>> = { 이에요: "예요", 이: "가", 을: "를", 은: "는", 과: "와", 으로: "로" };

/** Stands for that word in a name of theirs meanwhile: no name has this sign. */
const KEPT = "\uE000";

/** What is said of the person's own Chrome, of another `browser` of theirs that is made of it. What is a name of a computer, a profile or a file goes through `keep`, and stays as it is. */
export function named(browser: string | undefined, says: (keep: (name: string) => string) => string): string {
  if (!browser) return says((name) => name);
  return says((name) => name.replaceAll("Chrome", KEPT)).split(BUTTON).map((part) => BUTTON.test(part) ? part
    : part.replace(/Chrome(이에요|으로|이|을|은|과)?/g, (_, after: string | undefined) => browser + (after ? OPEN[after] : ""))).join("").replaceAll(KEPT, "Chrome");
}
