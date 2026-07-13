#!/bin/zsh
set -euo pipefail

ROOT="/Users/y43dz/Work/github/Qqun-check"
LMS="$HOME/.lmstudio/bin/lms"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"

cd "$ROOT"
mkdir -p data/media

if ! "$LMS" server status >/dev/null 2>&1; then
  "$LMS" server start --port 1234 --bind 127.0.0.1
fi

if ! "$LMS" ps --json | /opt/homebrew/bin/node -e '
  let input = "";
  process.stdin.on("data", (chunk) => input += chunk);
  process.stdin.on("end", () => {
    try {
      const models = JSON.parse(input);
      process.exit(models.some((model) => model.identifier === "google/gemma-4-12b-qat") ? 0 : 1);
    } catch {
      process.exit(1);
    }
  });
'; then
  "$LMS" load google/gemma-4-12b-qat \
    --context-length 8192 \
    --gpu max \
    --parallel 2 \
    --identifier google/gemma-4-12b-qat \
    -y
fi

exec /opt/homebrew/bin/node src/server.js
