/** GET /api/updates: what a PC says of its own releases, as far as the new screens read it (packages/protocol/update.ts; a test at the host holds both together). */
export interface Updates {
  managed: boolean;
  phase: "idle" | "checking" | "building" | "restarting" | "error";
  current_version: string | null;
  latest_revision: string | null;
  latest_version: string | null;
  available: boolean;
  checked_at: string | null;
  blocked_reason: string | null;
  error: string | null;
  error_code?: string | null;
  /** Installs the release it is asked for and nothing else. A PC from before that is not asked. */
  revision_bound_install?: boolean | undefined;
}

/** GET /api/telemetry: whether the anonymous counts go out, and all that is in them. */
export interface Counts { enabled: boolean; blocked_by_env: boolean; next: unknown; active: unknown; counts?: unknown; settings_use?: unknown }
