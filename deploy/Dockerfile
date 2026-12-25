# NAS Main Coordinator & Versioned Agent Studio Container
# Runs on Synology Container Manager / QNAP Container Station / Linux Docker
FROM node:24-bookworm-slim

ARG JJ_VER=0.48.0
ARG DOLT_VER=2.8.0
ARG GH_VER=2.69.0
# SHA-256 of each release file as its project publishes it. jj and Dolt are the values of scripts/tools.json (tests/install-tools-test.js
# checks that they match); gh is from gh_<version>_checksums.txt of its release.
ARG JJ_SHA256_AMD64=8b9f6a597d9c06a6e12cc4462438ce0b19c8bf493344423f8d66a099601ffd2e
ARG JJ_SHA256_ARM64=70e76772b37f5ef6bab8f896958b9bff9c9ace880b7219f7ca22a31887603dd9
ARG DOLT_SHA256_AMD64=7114cbaca2e6cfbb55125e02107063848efd126e4ce680fdbd5313171290215f
ARG DOLT_SHA256_ARM64=d9c5e05565516cf0ba6d7189d7808b9cb390390ae78d4b9519a692dcf8d042fb
ARG GH_SHA256_AMD64=6e3079e1220920eb61b9e8b68093f6e84b6fb0676ac7da3716689421134c7cff
ARG GH_SHA256_ARM64=b910b612ad001c2bce19f1cfab6c97af5afb9038abb815bbc667920901281216

RUN apt-get update && apt-get install -y --no-install-recommends \
    git openssh-client ca-certificates curl tar gzip python3 sqlite3 \
  && rm -rf /var/lib/apt/lists/*

# Native Jujutsu (jj), Dolt and GitHub CLI (gh) for Linux (amd64 or arm64). Each file is checked against its SHA-256 before it is unpacked.
RUN set -e; ARCH=$(dpkg --print-architecture); \
    if [ "$ARCH" = "amd64" ]; then JJ_ARCH="x86_64"; DOLT_ARCH="amd64"; GH_ARCH="amd64"; JJ_SHA="$JJ_SHA256_AMD64"; DOLT_SHA="$DOLT_SHA256_AMD64"; GH_SHA="$GH_SHA256_AMD64"; \
    elif [ "$ARCH" = "arm64" ]; then JJ_ARCH="aarch64"; DOLT_ARCH="arm64"; GH_ARCH="arm64"; JJ_SHA="$JJ_SHA256_ARM64"; DOLT_SHA="$DOLT_SHA256_ARM64"; GH_SHA="$GH_SHA256_ARM64"; \
    else echo "Unsupported arch: $ARCH"; exit 1; fi; \
    cd /tmp; \
    curl -fsSL -o jj.tgz "https://github.com/jj-vcs/jj/releases/download/v${JJ_VER}/jj-v${JJ_VER}-${JJ_ARCH}-unknown-linux-musl.tar.gz"; \
    echo "${JJ_SHA}  jj.tgz" | sha256sum -c -; \
    tar -xzf jj.tgz -C /usr/local/bin ./jj; \
    curl -fsSL -o dolt.tgz "https://github.com/dolthub/dolt/releases/download/v${DOLT_VER}/dolt-linux-${DOLT_ARCH}.tar.gz"; \
    echo "${DOLT_SHA}  dolt.tgz" | sha256sum -c -; \
    tar -xzf dolt.tgz -C /tmp; mv /tmp/dolt-linux-${DOLT_ARCH}/bin/dolt /usr/local/bin/dolt; \
    curl -fsSL -o gh.tgz "https://github.com/cli/cli/releases/download/v${GH_VER}/gh_${GH_VER}_linux_${GH_ARCH}.tar.gz"; \
    echo "${GH_SHA}  gh.tgz" | sha256sum -c -; \
    tar -xzf gh.tgz -C /tmp; mv /tmp/gh_${GH_VER}_linux_${GH_ARCH}/bin/gh /usr/local/bin/gh; \
    rm -rf /tmp/jj.tgz /tmp/dolt.tgz /tmp/gh.tgz /tmp/dolt-linux-* /tmp/gh_*

WORKDIR /app
COPY package*.json ./
# --ignore-scripts: jj and Dolt are installed above, and only package.json is here yet (the postinstall would run scripts/install-tools.js)
RUN npm ci --omit=dev --ignore-scripts || npm install --omit=dev --ignore-scripts
COPY --chown=root:root . .
# The server runs as the image's unprivileged node user (uid 1000), not as root. The entrypoint starts as root only to hand /data and
# /backups to that user (once, when an older image left them to root) and to give it a readable copy of the master key, then drops to it.
RUN chmod 0755 /app/deploy/docker-entrypoint.sh && chmod -R go-w /app \
    && mkdir -p /data /backups && chown -R node:node /data /backups /home/node

ENV TZ=Asia/Seoul \
    PORT=47862 \
    LIVE_VIEW_HOST=0.0.0.0 \
    CLUSTER_ROLE=nas-coordinator \
    NAS_DATA_DIR=/data \
    AGENTCHAT_MASTER_KEY_FILE=/run/secrets/agentchat/master.key

VOLUME ["/data", "/backups"]
EXPOSE 47862

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:47862/api/work-versions/capabilities >/dev/null || exit 1

ENTRYPOINT ["/app/deploy/docker-entrypoint.sh"]
CMD ["node", "deploy/start-nas.js"]
