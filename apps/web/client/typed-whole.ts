/**
 * What somebody types stays in its field also where the page is drawn anew in that very moment. React hears of an `input`
 * only as it comes back up; what waited for its turn, as the answer to a request, may run before that and write the words
 * from before into the field. React then finds nothing new in it, and the letters are gone; a syllable that an input method
 * still makes breaks off. So nothing is written into a field while its `input` is on the way down to it.
 */
const held = new WeakSet<Element>();
addEventListener("input", ({ target }) => {
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) || held.has(target)) return;
  // React has one of its own on each field, by which it knows what it wrote there
  const own = Object.getOwnPropertyDescriptor(target, "value"), has = own ?? Object.getOwnPropertyDescriptor(target instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, "value")!;
  Object.defineProperty(target, "value", { ...has, configurable: true, set() {} });
  held.add(target);
  const free = (): void => {
    if (!held.delete(target)) return;
    if (own) Object.defineProperty(target, "value", own); else Reflect.deleteProperty(target, "value");
  };
  target.addEventListener("input", free, { capture: true, once: true });
  // should something keep it from getting there
  setTimeout(free);
}, true);
