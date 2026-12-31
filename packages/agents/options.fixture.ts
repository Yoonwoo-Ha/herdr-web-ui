/**
 * For tests: the options that Node 22.23.3, Bun 1.5.0 and Python 3.12.3 have for running a file, as each of them says in its
 * help. Each one was asked of the real program with two scripts behind it: a flag runs the first, and one whose value is the
 * next word the second, or a script behind a value that it takes. `code`: with these none of the scripts ran. Two flags of
 * Bun, `--inspect-brk` and `--inspect-wait`, are so by its help alone: with them it waits for somebody who looks for faults.
 */
const words = (names: string): readonly string[] => names.trim().split(/\s+/);
export const OPTIONS: Readonly<Record<"node" | "bun" | "python3", { flags: readonly string[]; valued: readonly string[]; code: readonly (readonly string[])[] }>> = {
  node: {
    flags: words(`--abort-on-uncaught-exception --allow-addons --allow-child-process --allow-wasi --allow-worker --cpu-prof --disable-sigusr1 --disable-wasm-trap-handler --disallow-code-generation-from-strings --enable-etw-stack-walking --enable-network-family-autoselection --enable-source-maps --entry-url
      --experimental-addon-modules --experimental-async-context-frame --experimental-eventsource --experimental-import-meta-resolve --experimental-inspector-network-resource --experimental-network-inspection --experimental-permission --experimental-print-required-tla --experimental-require-module
      --experimental-test-coverage --experimental-test-module-mocks --experimental-transform-types --experimental-vm-modules --experimental-webstorage --experimental-worker-inspection --expose-gc --force-context-aware --force-node-api-uncaught-exceptions-policy --frozen-intrinsics --heap-prof
      --huge-max-old-generation-size --insecure-http-parser --inspect --inspect-brk --interactive --interpreted-frames-native-stack --jitless --no-addons --no-deprecation --no-experimental-detect-module --no-experimental-fetch --no-experimental-global-customevent --no-experimental-global-navigator
      --no-experimental-global-webcrypto --no-experimental-repl-await --no-experimental-require-module --no-experimental-sqlite --no-experimental-strip-types --no-experimental-websocket --no-extra-info-on-fatal-exception --no-force-async-hooks-checks --no-global-search-paths
      --no-network-family-autoselection --no-warnings --node-memory-debug --openssl-legacy-provider --openssl-shared-config --pending-deprecation --permission --preserve-symlinks --preserve-symlinks-main --prof --report-compact --report-exclude-env --report-exclude-network --report-on-fatalerror
      --report-on-signal --report-uncaught-exception --test-force-exit --test-only --test-update-snapshots --throw-deprecation --trace-atomics-wait --trace-deprecation --trace-env --trace-env-js-stack --trace-env-native-stack --trace-exit --trace-promises --trace-sigint --trace-sync-io --trace-tls
      --trace-uncaught --trace-warnings --track-heap-objects --use-bundled-ca --use-env-proxy --use-openssl-ca --use-system-ca --watch --watch-preserve-output --zero-fill-buffers -i`),
    valued: words(`--allow-fs-read --allow-fs-write --conditions --cpu-prof-dir --cpu-prof-interval --cpu-prof-name --debug-port --diagnostic-dir --disable-proto --disable-warning --dns-result-order --env-file --env-file-if-exists --experimental-config-file --experimental-default-type --experimental-loader
      --experimental-test-isolation --heap-prof-dir --heap-prof-interval --heap-prof-name --heapsnapshot-near-heap-limit --heapsnapshot-signal --icu-data-dir --import --input-type --inspect-port --inspect-publish-uid --loader --localstorage-file --max-http-header-size --max-old-space-size-percentage
      --network-family-autoselection-attempt-timeout --openssl-config --redirect-warnings --report-dir --report-directory --report-filename --report-signal --require --secure-heap --secure-heap-min --snapshot-blob --test-concurrency --test-coverage-branches --test-coverage-exclude --test-coverage-functions
      --test-coverage-include --test-coverage-lines --test-name-pattern --test-reporter --test-reporter-destination --test-shard --test-skip-pattern --test-timeout --title --tls-cipher-list --tls-keylog --trace-event-categories --trace-event-file-pattern --trace-require-module --unhandled-rejections
      --use-largepages --v8-pool-size --watch-kill-signal --watch-path -C -r`),
    code: [["-e", "1"], ["-p", "1"], ["-pe", "1"], ["--eval", "1"], ["--eval=1"], ["--print", "1"], ["-"], ["--run", "build"]],
  },
  bun: {
    flags: words(`--aot --bun --config --cpu-prof --cpu-prof-md --experimental-http2-fetch --experimental-http3-fetch --experimental-stream-iter --expose-gc --heap-prof --heap-prof-md --hot --if-present --ignore-dce-annotations --insecure-http-parser --inspect --inspect-brk --inspect-wait --interactive
      --jsx-side-effects --no-addons --no-clear-screen --no-compile-runtime --no-deprecation --no-env-file --no-exit-on-error --no-ffi-cc --no-install --no-macros --no-orphans --no-warnings --parallel --pending-deprecation --prefer-latest --prefer-offline --preserve-symlinks --preserve-symlinks-main
      --redis-preconnect --runExternalCode --sequential --silent --smol --sql-preconnect --target --throw-deprecation --tls-max-v1 --tls-min-v1 --trace-deprecation --trace-warnings --use-bundled-ca --use-openssl-ca --use-system-ca --watch --zero-fill-buffers -b -i`),
    valued: words(`--conditions --console-depth --cpu-prof-dir --cpu-prof-interval --cpu-prof-name --cron-period --cron-title --cwd --define --disable-warning --dns-result-order --drop --elide-lines --env-file --extension-order --feature --fetch-preconnect --heap-prof-dir --heap-prof-interval --heap-prof-name --import --install --jsx-factory
      --jsx-fragment --jsx-import-source --jsx-runtime --loader --main-fields --max-http-header-size --port --preload --redirect-warnings --require --shell --title --tsconfig-override --unhandled-rejections --user-agent --watch-kill-signal -d -l -r`),
    code: [["-e", "1"], ["-e1"], ["-be", "1"], ["-p", "1"], ["-pe", "1"], ["--eval=1"], ["--print=1"]],
  },
  python3: {
    flags: words(`-B -E -I -O -OO -P -S -b -d -i -q -s -u -v`),
    valued: words(`--check-hash-based-pycs -W -X`),
    code: [["-c", "1"], ["-c1"], ["-uc", "1"], ["-m", "json.tool"], ["-mjson.tool"], ["-"]],
  },
};
