/** How many lines came and went. */
export const Counts = ({ added, removed }: { added: number; removed: number }) => <span className="flex-none font-mono text-xs"><span className="text-done">+{added}</span> <span className="text-blocked">−{removed}</span></span>;
