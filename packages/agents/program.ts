/** What runs a script: node, bun and Python, which a Mac may write with a capital. */
const RUNTIME = /(?:^|\/)(?:(bun|node(?:js)?)|python[\d.]*)(?:\.exe)?$/i;
/** The long options of Node 22 and Bun 1.5 whose value is the next word. None of them is a flag of the other one. Any that stands not here is a flag, or has its value behind a `=`, as those of V8 do. */
const VALUED = new Set(`--allow-fs-read --allow-fs-write --conditions --console-depth --cpu-prof-dir --cpu-prof-interval --cpu-prof-name --cron-period --cron-title --cwd --debug-port --define --diagnostic-dir --disable-proto --disable-warning --dns-result-order --drop --elide-lines --env-file --env-file-if-exists --experimental-config-file
  --experimental-default-type --experimental-loader --experimental-test-isolation --extension-order --feature --fetch-preconnect --heap-prof-dir --heap-prof-interval --heap-prof-name --heapsnapshot-near-heap-limit --heapsnapshot-signal --icu-data-dir --import --input-type --inspect-port
  --inspect-publish-uid --install --jsx-factory --jsx-fragment --jsx-import-source --jsx-runtime --loader --localstorage-file --main-fields --max-http-header-size --max-old-space-size-percentage --network-family-autoselection-attempt-timeout --openssl-config --port --preload --redirect-warnings
  --report-dir --report-directory --report-filename --report-signal --require --secure-heap --secure-heap-min --shell --snapshot-blob --test-concurrency --test-coverage-branches --test-coverage-exclude --test-coverage-functions --test-coverage-include --test-coverage-lines --test-name-pattern --test-reporter
  --test-reporter-destination --test-shard --test-skip-pattern --test-timeout --title --tls-cipher-list --tls-keylog --trace-event-categories --trace-event-file-pattern --trace-require-module --tsconfig-override --unhandled-rejections --use-largepages --user-agent --v8-pool-size --watch-kill-signal
  --watch-path`.split(/\s+/));
/** By runtime. `code`: with these no file is the script, but code, a module or a name in package.json. `valued`: the value of these is the next word. Letters may share one `-`, and Node takes a `_` for a `-`. */
const READS = {
  js: { code: /^(?:-|-[bi]*[ep].*|--(?:eval|print|run)(?:=.*)?)$/s, valued: (word: string) => /^-[bi]*[Cdlr]$/.test(word) || VALUED.has(word.replaceAll("_", "-")) },
  python: { code: /^(?:-|-(?!-)[^cmXW]*[cm].*)$/s, valued: (word: string) => /^(?:-(?!-)[^cmXW]*[XW]|--check-hash-based-pycs)$/.test(word) },
};

/**
 * A command as its program reads it. `path`, with `/` on every system: the program, or the script that it hands to node, bun or
 * Python, and "" where that is code, or a module: no name of a file tells of it. `own`: the words behind it, up to a `--`, as a message may follow that.
 */
export function commandIn(argv: readonly string[]): { path: string; own: readonly string[] } {
  const [program = "", ...rest] = argv.map((word) => word.replaceAll("\\", "/")), [isRuntime, js] = RUNTIME.exec(program) ?? [];
  const behind = (at: number, path = rest[at - 1] ?? "") => { const own = rest.slice(at), end = own.indexOf("--"); return { path, own: end < 0 ? own : own.slice(0, end) }; };
  if (isRuntime === undefined) return behind(0, program);
  const { code, valued } = js ? READS.js : READS.python;
  for (let at = 0; at < rest.length; at++) {
    const word = rest[at]!;
    if (word === "--") return behind(at + 2);
    if (!word.startsWith("-")) return behind(at + 1);
    // the code of Python is the next word where none stands with its letter, and behind that Hermes has words of its own
    if (code.test(word)) return behind(!js && /^-[^cm]*[cm]$/.test(word) ? at + 2 : at + 1, "");
    if (valued(word)) at++;
  }
  return behind(rest.length, "");
}

/** What is asked of it. `options`: each with the word right behind it, which counts as its value, as no list here says of every agent which of its options take one. `words`: the others, first a command of its own, or a message. */
interface Asked { options: readonly string[]; words: string }
function askedOf(argv: readonly string[]): Asked {
  const { own } = commandIn(argv), options: string[] = [], words: string[] = [];
  for (const [at, word] of own.entries()) {
    if (word.startsWith("-")) options.push(word);
    else if (/^-[^=]*$/.test(own[at - 1] ?? "")) options[options.length - 1] += `=${word}`;
    else words.push(word);
  }
  return { options, words: words.join("\0") };
}

/** The options and the commands of its own that have it work for another program, which talks to it message by message or over a protocol. */
const FED = /^--(?:input-format=stream-json|mode=rpc|(?:experimental-)?acp(?:=.*)?)$/s, SERVES = /^(?:acp|(?:mcp\0)?serve|(?:app|mcp)-server)(?:\0|$)/;
/** Those that have it print one answer and end. */
const PRINTS = /^(?:-p|--print|--output-format)(?:=|$)/, RUNS = /^exec(?:\0|$)/;
const serves = ({ options, words }: Asked): boolean => SERVES.test(words) || options.some((option) => FED.test(option));
/** Whether another program feeds it, and has the terminal itself. */
export const isFed = (argv: readonly string[]): boolean => serves(askedOf(argv));
/** Whether somebody can type to it in its terminal. */
export const isTypedTo = (argv: readonly string[]): boolean => { const asked = askedOf(argv); return !serves(asked) && !RUNS.test(asked.words) && !asked.options.some((option) => PRINTS.test(option)); };
