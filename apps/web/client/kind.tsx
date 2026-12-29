import type { ReactNode } from "react";
import { later } from "./later.ts";
import type { Sign } from "./marks-of.ts";

const useKinds = later(() => import("./kinds.ts"));
const Drawn = ({ sign }: { sign: Sign | undefined }) => <i className="kind" aria-hidden {...sign && { style: sign.tint, dangerouslySetInnerHTML: { __html: sign.svg } }} />;

/** The small sign of the kind a file is of, by its name. It comes a moment after the words, and has its room before. `other`: what stands there in place of a plain sheet, for a kind that it does not know. */
export function Kind({ of, folder = false, other }: { of: string; folder?: boolean; other?: ReactNode }) {
  const kinds = useKinds(), known = folder ? kinds?.FOLDER : kinds?.signOf(of);
  return kinds && !known && other !== undefined ? other : <Drawn sign={known ?? kinds?.PLAIN} />;
}

/** What code is written in: by the sign of its language, or by its word where it has no sign of its own and where the signs do not come. */
export function Language({ of }: { of: string }) {
  const kinds = useKinds(), failed = useKinds.useFailed(), sign = kinds?.languageSign(of);
  return <span className="flex flex-none font-mono" role="img" aria-label={of} title={of}>{sign || (!kinds && !failed) ? <Drawn sign={sign ?? undefined} /> : of}</span>;
}
