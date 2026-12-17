// The slash commands a pane's agent understands, and what the bridge knows of one a user sent.

/** GET /api/pane/commands: one slash command the pane's agent understands. */
export interface SlashCommand {
  /** without the leading slash (or `$`) */
  name: string;
  description: string;
  source: "builtin" | "user" | "project" | "skill" | "plugin";
  /** `$`: typed as `$name` (Codex skills); `@`: typed as `@name`; otherwise `/name` */
  trigger?: "$" | "@" | undefined;
  /**
   * where a skill comes from, for every agent: `user` is the person's own (the agent's own
   * directory or ~/.agents/skills), `project` the checkout's, `bundled` ships with the agent,
   * `plugin` comes with one of its plugins
   */
  origin?: "user" | "project" | "bundled" | "plugin" | undefined;
  /** how the command behaves per typed form (bare, with a subcommand, anything else) */
  forms?: CommandForm[] | undefined;
  /** `agent-hidden`: the agent's own menu hides it, it still sends when typed */
  visibility?: "offered" | "agent-hidden";
  /** Omit this ordinary live control from Chat suggestions without changing how typed commands run. */
  readonly chatPaletteHidden?: true;
  /**
   * The argument Chat picks itself where the command is sent without one: in place of sending it, Chat opens the
   * pane's model switch (GET /api/pane/model) at its models or its reasoning levels, and the pick goes to the agent as
   * that switch sends it (Antigravity's `/model` and `/effort`). Only where the pane has the switch and something to
   * choose there; elsewhere, and from a client that does not know this field, the command is sent as typed.
   */
  readonly picker?: "model" | "effort";
  /** where this row came from, and whether it was checked against the running agent version */
  provenance?: {
    /** how the row was found: `scan` read from disk, `static` shipped with the bridge, `native` asked of the agent */
    transport: "scan" | "static" | "native";
    /** whether the row was checked against the running agent's version */
    verified: boolean;
  };
  /** a skill or custom command that has the same name as a builtin */
  shadows?: "builtin";
  /** stable identity: the canonical path for a skill or custom command file, the qualified name otherwise */
  id?: string | undefined;
}

/** One way a command can be typed and what it needs from the user. */
export interface CommandForm {
  /** `bare`: no argument; `{ sub }`: that subcommand; `other`: any other argument */
  match: "bare" | {
    /** the subcommand this form applies to */
    sub: string;
  } | "other";
  /** what the form needs from the user: `none` means its effect is persisted where the bridge reads it */
  interaction: "none" | "dialog" | "unknown";
  /** the dialog this form opens, when `interaction` is `dialog` */
  dialog?: string | undefined;
}

/** What the bridge knows about a command a user sent: accepted is never the same as done. */
export interface CommandOutcome {
  /** the outcome's own id */
  id: string;
  /** the pane the command was sent to */
  pane_id: string;
  /** the command text as sent */
  text: string;
  /** how far the command is known to have got; `accepted` only means the bridge sent it */
  state: "accepted" | "interaction-required" | "result-observed" | "terminal-required" | "unknown";
  /** what showed the state, and when (ISO time) */
  evidence: {
    /** where the evidence was read from */
    kind: "transcript" | "dialog" | "recognized-result" | "native" | "side-store";
    /** when it was seen (ISO time) */
    at: string;
  }[];
  /** a passing view of the result, never merged into history */
  preview?: string;
  /** what the command printed, verbatim with its line breaks, when a registered result reader recognized it (evidence `recognized-result`), or what the agent answered a command sent on its own channel (evidence `native`, path `live`); bounded like `preview`, withheld from observers like it, never merged into history */
  result_text?: string;
  /** the command changed the agent's command list: refetch it */
  catalog_changed?: true;
  /** why the bridge knows the command needs the terminal, such as a skill the agent did not attach */
  note?: string;
  /** the skills the agent did not attach, so the command went as plain text: the chip names them in the user's language */
  unattached_skills?: string[];
  /** how the command reached the agent: as data on a channel of its own (`live`) or typed into its terminal (`typed`); absent from a bridge older than it */
  path?: "live" | "typed";
  /** when the outcome was created (ISO time) */
  created_at: string;
  /** when the outcome last changed (ISO time) */
  updated_at: string;
}
