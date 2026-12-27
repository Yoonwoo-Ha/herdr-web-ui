import "../../apps/web/src/lib/builtins.ts";
// before the client, which reads its way as it loads
import "./boot.ts";
import "../../apps/web/src/pwa.ts";
import "../client/main.tsx";
