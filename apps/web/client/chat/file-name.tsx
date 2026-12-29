import type { ReactNode } from "react";
import { Kind } from "../kind.tsx";
import { isSure, nameFrom } from "./paths.ts";
import "../written.css";

/**
 * A file or a folder by the sign of its kind and its bare name, in an element of the class `file`; with as much of its folder as
 * tells it from another one beside it, whose ends `shared` has (paths.ts), and with all of it where it is not `sure` that it is
 * one. What stands before that is there for a copy, for the browser's search and for who hears it. `words`: what is said
 * instead of its name.
 */
export function FileName({ path, shared = "", folder = /[\\/]$/.test(path), sure = folder || isSure(path), words }: { path: string; shared?: string; folder?: boolean; sure?: boolean; words?: ReactNode }) {
  const from = sure && !words ? nameFrom(path, shared) : 0;
  // the sign stands before the name, wherever it comes here: between the two parts of a path it would be heard as a blank
  return <>{from > 0 && <span className="whole">{path.slice(0, from)}</span>}<span className="name">{words || path.slice(from)}<Kind of={path} folder={folder} /></span></>;
}
