const options = (valued: string, bare: string) => ({ valued: new Set(valued.split(" ")), bare: new Set(bare.split(" ")) });

/**
 * Each agent's options for the model, effort, folders, conversation and prompt, read from its own `--help` in an isolated
 * HOME on 2026-12-22 (the version beside each): those that need a value, then those that take none or may go without.
 * An option missing here costs its call the saved mode and never widens it, so this list need not follow each release.
 */
export const PLAIN_OPTIONS: Readonly<Record<string, ReturnType<typeof options>>> = {
  // of --settings only Ultracode's own object
  claude: options("--model --effort --add-dir --system-prompt --append-system-prompt --name -n --session-id --settings", "--continue -c --resume -r --fork-session --worktree -w --verbose"), // 2.1.354
  // of -c only the model and its effort
  codex: options("--model -m --config -c --add-dir --cd -C --image -i", "--last --worktree --no-alt-screen"), // 0.179.0
  opencode: options("--session -s --prompt", "--continue -c"), // 2.2.2
  grok: options("--model -m --reasoning-effort --effort --add-dir --cwd --session-id -s", "--continue -c --resume -r --fork-session --worktree -w"), // 1.0.92
  agy: options("--model --effort --add-dir --conversation --resume -r --prompt-interactive -i", "--continue -c"), // 1.6.1
  omp: options("--model --thinking --add-dir --cwd --system-prompt --append-system-prompt", "--continue -c --resume -r"), // 18.14.0
  omo: options("--model --provider --thinking --session --session-id --name -n --system-prompt --append-system-prompt", "--continue -c --resume -r --verbose"), // 5.1.164
  droid: options("--append-system-prompt --cwd --fork", "--resume -r --last --worktree -w"), // 1.9.0
  qwen: options("--model -m --prompt-interactive -i --system-prompt --append-system-prompt --include-directories --add-dir --session-id", "--continue -c --resume -r --fork-session --worktree"), // 0.28.4
  devin: options("--model --prompt-file --verbosity", "--continue -c --resume -r"), // 3000.12.43
  muse: options("--model --reasoning-effort --effort --image", "--worktree -w"), // 1.4.25
  gemini: options("--model -m --prompt-interactive -i --include-directories --session-id", "--resume -r --worktree -w"), // 0.71.1
  kimi: options("--model -m --add-dir", "--session -S --continue -c"), // 2.8.1
};
