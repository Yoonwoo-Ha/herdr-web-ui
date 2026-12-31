import type { Detail } from "./v1.ts";

/** A question as an agent gave it to its tool for that, in Markdown. `recommended`: the place of the answer that its program calls so. */
export interface Asks { id: string; header: string; question: string; many: boolean; recommended?: number; options: { label: string; description: string; preview: string }[] }

const text = (value: unknown): string => typeof value === "string" ? value : "";

/** What a call of such a tool asks; nothing where it is one of another tool. */
export function asksIn(input: Detail["given"]): Asks[] {
  const list: unknown[] = Array.isArray(input["questions"]) ? input["questions"] : Array.isArray(input["choices"]) ? [{ question: input["question"], options: input["choices"] }] : [];
  const asks = list.map((one): Asks => {
    const { id, header, question, options, multiSelect, recommended } = Object(one);
    return {
      id: text(id), header: text(header), question: text(question), many: multiSelect === true, ...typeof recommended === "number" && { recommended },
      options: (Array.isArray(options) ? options : []).map((option) => typeof option === "string" ? { label: option, description: "", preview: "" } : { label: text(option?.label), description: text(option?.description), preview: text(option?.preview) }),
    };
  });
  return asks.every(({ question, options }) => question && options.every(({ label }) => label)) ? asks : [];
}
