import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import type { SlashCommand } from "../../../../packages/protocol/protocol.ts";
import { ApiError } from "@ovis/sdk/host";
import type { useT } from "./i18n.ts";
import { userErrorMessage } from "./userError.ts";
import { fetchAgentCommandsCached, peekAgentCommands } from "./dialogCache.ts";

export const SKILLS_MS = 300;
export const BUSY_RETRY_MS = [1_000, 2_000, 5_000, 15_000, 30_000];
const MAX_BUSY_WAIT_MS = 60_000;

export type AgentSkills = { rows: SlashCommand[]; note: string | null } | null;

function skillRows(commands: readonly SlashCommand[]): SlashCommand[] {
  return commands.filter((command) => command.source === "skill");
}

export function useAgentSkills(
  open: boolean,
  agent: string,
  folder: string | null,
  fetchAgentCommands: (agent: string, cwd: string | null) => Promise<SlashCommand[]>,
  t: ReturnType<typeof useT>,
  machineId = "local",
): [AgentSkills, Dispatch<SetStateAction<AgentSkills>>] {
  const [skills, setSkills] = useState<AgentSkills>(null);
  const previous = useRef<{ open: boolean; agent: string; folder: string | null }>({ open: false, agent: "", folder: null });

  useEffect(() => {
    const prev = previous.current;
    previous.current = { open, agent, folder };
    if (!open || agent === "") return;

    const cached = peekAgentCommands(machineId, agent, folder);
    if (cached !== null) setSkills({ rows: skillRows(cached), note: null });

    // Initial dialog open or switching agent fetches immediately (0ms); keep 300ms debounce while typing a folder path.
    const typingFolder = prev.open && prev.agent === agent && prev.folder !== folder;

    let cancelled = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = (): void => {
      void fetchAgentCommandsCached(machineId, agent, folder, fetchAgentCommands)
        .then((commands) => {
          if (!cancelled) setSkills({ rows: skillRows(commands), note: null });
        })
        .catch((reason: unknown) => {
          if (cancelled) return;
          if (reason instanceof ApiError && reason.status === 503 && reason.code === "file_busy" && tries < BUSY_RETRY_MS.length) {
            timer = setTimeout(ask, Math.min(Math.max(BUSY_RETRY_MS[tries++]!, reason.retryAfterMs ?? 0), MAX_BUSY_WAIT_MS));
            return;
          }
          const note = reason instanceof ApiError && reason.code === "invalid_cwd" ? t("Skills are listed once the directory exists.")
            : reason instanceof ApiError && reason.status === 404 ? t("This PC's bridge does not list skills yet.")
              : userErrorMessage(reason).message;
          setSkills({ rows: [], note });
        });
    };

    if (typingFolder) {
      timer = setTimeout(ask, SKILLS_MS);
    } else {
      ask();
    }

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [open, agent, folder, machineId]);
  return [skills, setSkills];
}
