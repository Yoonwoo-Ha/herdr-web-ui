FROM ubuntu:24.04

# entrypoint.sh registers with --disableupdate: raise this within 30 days of a new actions/runner release
ARG RUNNER_VERSION=2.338.2
ARG RUNNER_SHA256=baebf204307bac6193480852732f0aba2ae97b6c5597c244f4d5558390147c40
ARG GH_VERSION=2.102.0
ARG GH_SHA256=bb766f710eef8ede859c18578c72c327597cd4c8a85b06001b1f3843c6019386
# The image carries the Chromium of every playwright-core version listed here; playwright-core in bun.lock must be one
# of them (scripts/self-hosted-runner.test.ts). A bump lists the old and the new version until every runner runs the
# new image and the lockfile has moved (README "Playwright bump"), then drops the old one: each extra version is one
# more Chromium.
ARG PLAYWRIGHT_VERSIONS="1.63.0 1.65.2"
ARG BUN_VERSION=1.4.4
ARG BUN_SHA256=bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c
# Other Bun releases a job may ask for (setup-ci's bun-version), each "<version>:<SHA-256 of bun-linux-x64.zip>", under
# /opt/bun/<version>; scripts/ci-preinstalled-tools.sh puts the one asked for first on PATH. A bump lists the new
# release here first and moves BUN_VERSION to it last, as older checkouts check BUN_VERSION only (README "Bun bump").
ARG BUN_MORE_VERSIONS="1.4.5:94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb 1.5.0:a88270d43012c3dd0bf41f1977af753851c383b179c889ae1dba822c43533b8e"
ARG NODE_VERSION=22.23.3
ARG NODE_SHA256=1084aa36196bba4c3a5e69a1ee388a6e4ff729dad09445fbcd434b28fe3c24af
ARG HERDR_VERSION=0.9.3
ARG HERDR_SHA256=18a8dc65f1c2fa485884344356dea1cfd911c6f06cf46fa78e193f4087f4dba7
# ci.yml's Rust PTY host job builds, tests, formats and lints the crates with this toolchain; keep it in step
# with EXPECTED_RUST_VERSION in scripts/ci-preinstalled-tools.sh.
ARG RUST_VERSION=1.100.0
ARG RUSTUP_VERSION=1.29.3
ARG RUSTUP_INIT_SHA256=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55

ENV DEBIAN_FRONTEND=noninteractive
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git jq unzip xz-utils tar ffmpeg python3 tini \
      openssh-client openssh-server iproute2 binutils tmux procps \
 && mkdir -p /run/sshd \
 && rm -rf /var/lib/apt/lists/*

# Install fixed Bun and Node releases system-wide so the unprivileged runner can use them.
RUN curl -fsSL -o /tmp/bun.zip \
      "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-x64.zip" \
 && echo "${BUN_SHA256}  /tmp/bun.zip" | sha256sum -c - \
 && unzip -q /tmp/bun.zip -d /tmp \
 && install -m 0755 /tmp/bun-linux-x64/bun /usr/local/bin/bun \
 && ln -s /usr/local/bin/bun /usr/local/bin/bunx \
 && rm -rf /tmp/bun.zip /tmp/bun-linux-x64

RUN for pin in ${BUN_MORE_VERSIONS}; do \
      version="${pin%%:*}"; sha="${pin#*:}"; \
      curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v${version}/bun-linux-x64.zip" \
      && echo "${sha}  /tmp/bun.zip" | sha256sum -c - \
      && unzip -q /tmp/bun.zip -d /tmp \
      && install -D -m 0755 /tmp/bun-linux-x64/bun "/opt/bun/${version}/bun" \
      && ln -s bun "/opt/bun/${version}/bunx" \
      && [ "$("/opt/bun/${version}/bun" --version)" = "${version}" ] \
      && rm -rf /tmp/bun.zip /tmp/bun-linux-x64 || exit 1; \
    done

RUN curl -fsSL -o /tmp/node.tar.gz \
      "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.gz" \
 && echo "${NODE_SHA256}  /tmp/node.tar.gz" | sha256sum -c - \
 && tar xzf /tmp/node.tar.gz -C /usr/local/lib \
 && ln -s "/usr/local/lib/node-v${NODE_VERSION}-linux-x64/bin/node" /usr/local/bin/node \
 && ln -s "/usr/local/lib/node-v${NODE_VERSION}-linux-x64/bin/npm" /usr/local/bin/npm \
 && ln -s "/usr/local/lib/node-v${NODE_VERSION}-linux-x64/bin/npx" /usr/local/bin/npx \
 && ln -s "/usr/local/lib/node-v${NODE_VERSION}-linux-x64/bin/corepack" /usr/local/bin/corepack \
 && rm /tmp/node.tar.gz

RUN curl -fsSL -o /tmp/herdr \
      "https://github.com/herdrdev/herdr/releases/download/v${HERDR_VERSION}/herdr-linux-x86_64" \
 && echo "${HERDR_SHA256}  /tmp/herdr" | sha256sum -c - \
 && install -m 0755 /tmp/herdr /usr/local/bin/herdr \
 && rm /tmp/herdr

# Pre-baked checksum-pinned herdr-core archives for ci.yml's herdr-core-live job so self-hosted runs
# skip actions/cache network restores (ci.yml still verifies sha256sum on every run).
RUN mkdir -p /opt/hc-archives \
 && for entry in \
      "0.1.17:82ec44043f6894bfdb716b979b87cda43fd7fa46b0104e7b7bd93e64d1a9b877" \
      "0.1.18:5b2f97cb4b2a9d7a6b2cc5942628203ed9fbb7cc0c2b4b09ad8a6f5648e246b7" \
      "0.1.23:c2779a183d8dae5183e08a3492b7fcb24e95d5da26386428365a884a9c02066d"; do \
      v="${entry%%:*}"; sha="${entry#*:}"; \
      curl -fsSL --retry 3 "https://releases.herdr.dev/core/${v}/herdr-core-linux-x86_64.tar.gz" -o "/opt/hc-archives/${v}.tar.gz" \
      && echo "${sha}  /opt/hc-archives/${v}.tar.gz" | sha256sum -c - \
      || exit 1; \
    done \
 && chmod -R a+rX /opt/hc-archives

RUN useradd --create-home --uid 1001 --shell /bin/bash runner \
 && mkdir -p /home/runner/actions-runner \
 && curl -fsSL -o /tmp/runner.tar.gz \
      "https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/actions-runner-linux-x64-${RUNNER_VERSION}.tar.gz" \
 && echo "${RUNNER_SHA256}  /tmp/runner.tar.gz" | sha256sum -c - \
 && tar xzf /tmp/runner.tar.gz -C /home/runner/actions-runner \
 && rm /tmp/runner.tar.gz \
 && curl -fsSL -o /tmp/gh.tar.gz \
      "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_amd64.tar.gz" \
 && echo "${GH_SHA256}  /tmp/gh.tar.gz" | sha256sum -c - \
 && tar xzf /tmp/gh.tar.gz -C /tmp \
 && install -m 0755 "/tmp/gh_${GH_VERSION}_linux_amd64/bin/gh" /usr/local/bin/gh \
 && rm -rf /tmp/gh.tar.gz "/tmp/gh_${GH_VERSION}_linux_amd64" \
 && gh --version \
 && apt-get update \
 && /home/runner/actions-runner/bin/installdependencies.sh \
 && rm -rf /var/lib/apt/lists/* \
 && chown -R runner:runner /home/runner

# Chromium and its system libraries are installed as root at build time so jobs never need sudo. Each install would
# delete the browsers of the versions installed before it (Playwright's browser GC), so the GC is off.
RUN for version in ${PLAYWRIGHT_VERSIONS}; do \
      bunx "playwright-core@${version}" install-deps chromium \
      && PLAYWRIGHT_SKIP_BROWSER_GC=1 bunx "playwright-core@${version}" install chromium \
      || exit 1; \
    done \
 && chmod -R a+rX "${PLAYWRIGHT_BROWSERS_PATH}" \
 && rm -rf /root/.bun /root/.cache /var/lib/apt/lists/*

# Rust for the Rust PTY host job and for the static (musl) Linux PTY host a remote bundle carries (scripts/pty-sidecar.ts
# build linux-x64, so its target is installed here), after every other tool so a change here reuses the layers before
# it. The toolchain is root's and read-only to jobs; cargo keeps a job's registry downloads in the runner's own
# ~/.cargo (CARGO_HOME is left unset), which ends with the container. gcc links.
ENV RUSTUP_HOME=/opt/rustup
ENV PATH=/opt/cargo/bin:$PATH
RUN apt-get update \
 && apt-get install -y --no-install-recommends gcc libc6-dev \
 && rm -rf /var/lib/apt/lists/* \
 && curl -fsSL -o /tmp/rustup-init \
      "https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/x86_64-unknown-linux-gnu/rustup-init" \
 && echo "${RUSTUP_INIT_SHA256}  /tmp/rustup-init" | sha256sum -c - \
 && chmod 0755 /tmp/rustup-init \
 && CARGO_HOME=/opt/cargo /tmp/rustup-init -y --no-modify-path --profile minimal --component rustfmt --component clippy --default-toolchain "${RUST_VERSION}" \
      --target x86_64-unknown-linux-musl \
 && rm /tmp/rustup-init \
 && chmod -R a+rX /opt/rustup /opt/cargo \
 && rustc --version && cargo --version && cargo fmt --version && cargo clippy --version \
 && rustup target list --installed | grep -qx x86_64-unknown-linux-musl

# Pre-baked checksum-pinned static ffmpeg archive for scripts/ci-ffmpeg.sh so self-hosted
# browser-other shards skip 40 MB GitHub downloads (ci-ffmpeg.sh still verifies sha256sum every run).
RUN mkdir -p /opt/ffmpeg-static/b6.1.1 \
 && curl -fsSL --retry 3 \
      "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-linux-x64.gz" \
      -o /opt/ffmpeg-static/b6.1.1/ffmpeg.gz \
 && echo "bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa  /opt/ffmpeg-static/b6.1.1/ffmpeg.gz" | sha256sum -c - \
 && chmod -R a+rX /opt/ffmpeg-static

# Jobs check out under /w: check.ts puts herdr's socket under the workspace's .ci/, and a unix
# socket path is limited to about 100 bytes (the default _work under actions-runner is too long).
RUN mkdir /w && chown runner:runner /w

COPY entrypoint.sh /entrypoint.sh
RUN chmod 0755 /entrypoint.sh

# Runs before every job, outside the workflow's control: fork code never runs here (job-started.sh).
COPY job-started.sh /opt/runner-hooks/job-started.sh
RUN chmod 0755 /opt/runner-hooks/job-started.sh
ENV ACTIONS_RUNNER_HOOK_JOB_STARTED=/opt/runner-hooks/job-started.sh

USER runner
ENV USER=runner
WORKDIR /home/runner/actions-runner
ENTRYPOINT ["tini", "--", "/entrypoint.sh"]
