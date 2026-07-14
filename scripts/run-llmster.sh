#!/bin/zsh
set -euo pipefail

LLMSTER="${LLMSTER_PATH:-$(/usr/bin/find "$HOME/.lmstudio/llmster" -mindepth 2 -maxdepth 2 -type f -name llmster -perm -111 2>/dev/null | /usr/bin/sort | /usr/bin/tail -n 1)}"

if [[ -z "$LLMSTER" || ! -x "$LLMSTER" ]]; then
  echo "LM Studio daemon executable was not found under $HOME/.lmstudio/llmster" >&2
  exit 1
fi

exec "$LLMSTER"
