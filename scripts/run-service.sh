#!/bin/zsh
set -euo pipefail

SCRIPT_DIR="${0:A:h}"
ROOT="${SCRIPT_DIR:h}"
LMS="${LMS_PATH:-$HOME/.lmstudio/bin/lms}"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
NODE="$(command -v node)"
export MODEL_IDENTIFIER="${MODEL_IDENTIFIER:-google/gemma-4-12b-qat}"

cd "$ROOT"
mkdir -p data/media

if ! /usr/bin/curl --silent --fail --max-time 2 --noproxy '*' http://127.0.0.1:1234/v1/models >/dev/null 2>&1; then
  "$LMS" server start --port 1234 --bind 127.0.0.1
fi

if ! "$LMS" ps --json | "$NODE" -e '
  let input = "";
  process.stdin.on("data", (chunk) => input += chunk);
  process.stdin.on("end", () => {
    try {
      const models = JSON.parse(input);
      process.exit(models.some((model) => model.identifier === process.env.MODEL_IDENTIFIER) ? 0 : 1);
    } catch {
      process.exit(1);
    }
  });
'; then
  MODEL_KEY="$("$LMS" ls --json | "$NODE" -e '
    let input = "";
    process.stdin.on("data", (chunk) => input += chunk);
    process.stdin.on("end", () => {
      const models = JSON.parse(input);
      const expected = process.env.MODEL_IDENTIFIER;
      const model = models.find((item) => item.modelKey === expected)
        || models.find((item) => item.path?.includes("gemma-4-12B-it-QAT-GGUF/gemma-4-12B-it-QAT-Q4_0.gguf"));
      if (model) process.stdout.write(model.modelKey);
    });
  ')"
  if [[ -z "$MODEL_KEY" ]]; then
    echo "Gemma 4 12B QAT model was not found in the LM Studio index" >&2
    exit 1
  fi
  "$LMS" load "$MODEL_KEY" \
    --context-length 8192 \
    --gpu max \
    --parallel "${MODEL_PARALLEL:-1}" \
    --identifier "$MODEL_IDENTIFIER" \
    -y
fi

exec "$NODE" src/server.js
