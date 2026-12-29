/**
 * What the page starts with stays in one file. What is loaded later shares parts of it, which would else be files of their own:
 * more to load, and run before the way is handed in that they read. The signs that several later parts draw are one file and
 * not one each: a browser asks for six at a time, and a chat would have needed ten more. So a PC serves it (vite.config.ts),
 * and so the hosted shell has it (scripts/next-shell-build.ts).
 */
export const NEXT_CHUNKS = { groups: [{ name: "index", tags: ["$initial" as const] }, { name: "signs", test: /lucide-react\/dist\/esm\/icons\//, minShareCount: 2 }] };
