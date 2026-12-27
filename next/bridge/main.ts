import "./lib/builtins.ts";
// before the client, which reads its way as it loads
import "./boot.ts";
import "./lib/pwa.ts";
import "../client/main.tsx";
