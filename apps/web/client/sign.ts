import { createElement, forwardRef, type SVGProps } from "react";

interface Drawing { readonly node: readonly (readonly [string, SVGProps<SVGElement>])[] }

/** What draws a sign of lucide's in what is built (vite.config.ts): what this client asks of one, and no more. One without a name of its own is hidden from who listens. */
export default function sign({ node }: Drawing): ReturnType<typeof forwardRef<SVGSVGElement, SVGProps<SVGSVGElement> & { size?: number }>> {
  return forwardRef(({ size = 24, className = "", ...rest }, ref) => createElement("svg", {
    ref, xmlns: "http://www.w3.org/2000/svg", width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round",
    className: `lucide ${className}`, "aria-hidden": "role" in rest || "aria-label" in rest ? undefined : true, ...rest,
  }, ...node.map(([tag, given]) => createElement(tag, given))));
}
